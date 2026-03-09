import { gmail_v1, gmail } from "@googleapis/gmail";
import { getAuthenticatedClient } from "./auth.js";
import {
  getAllAccounts,
  getAccountByEmail,
  insertMessage,
  insertAttachment,
  updateAccountSync,
  startSyncLog,
  finishSyncLog,
  getMessageByGmailId,
  type MessageData,
} from "./db.js";

interface SyncOptions {
  full?: boolean;
  account?: string;
}

function getHeader(headers: gmail_v1.Schema$MessagePartHeader[] | undefined, name: string): string | null {
  if (!headers) return null;
  const header = headers.find((h) => h.name?.toLowerCase() === name.toLowerCase());
  return header?.value || null;
}

function decodeBase64Url(data: string): string {
  return Buffer.from(data, "base64url").toString("utf-8");
}

function extractBody(
  payload: gmail_v1.Schema$MessagePart | undefined
): { text: string | null; html: string | null } {
  let text: string | null = null;
  let html: string | null = null;

  if (!payload) return { text, html };

  // Simple body (no parts)
  if (payload.body?.data) {
    const decoded = decodeBase64Url(payload.body.data);
    if (payload.mimeType === "text/plain") text = decoded;
    if (payload.mimeType === "text/html") html = decoded;
    return { text, html };
  }

  // Multipart — recurse into parts
  if (payload.parts) {
    for (const part of payload.parts) {
      if (part.mimeType === "text/plain" && part.body?.data && !text) {
        text = decodeBase64Url(part.body.data);
      } else if (part.mimeType === "text/html" && part.body?.data && !html) {
        html = decodeBase64Url(part.body.data);
      } else if (part.mimeType?.startsWith("multipart/") && part.parts) {
        const nested = extractBody(part);
        if (!text && nested.text) text = nested.text;
        if (!html && nested.html) html = nested.html;
      }
    }
  }

  return { text, html };
}

function extractAttachments(
  payload: gmail_v1.Schema$MessagePart | undefined
): Array<{ filename: string | null; mimeType: string | null; size: number | null }> {
  const attachments: Array<{ filename: string | null; mimeType: string | null; size: number | null }> = [];

  if (!payload?.parts) return attachments;

  for (const part of payload.parts) {
    if (part.filename && part.filename.length > 0) {
      attachments.push({
        filename: part.filename,
        mimeType: part.mimeType || null,
        size: part.body?.size || null,
      });
    }
    // Recurse into nested multipart
    if (part.parts) {
      attachments.push(...extractAttachments(part));
    }
  }

  return attachments;
}

async function fetchAllMessageIds(
  api: gmail_v1.Gmail,
  query?: string
): Promise<string[]> {
  const ids: string[] = [];
  let pageToken: string | undefined;

  do {
    const res = await api.users.messages.list({
      userId: "me",
      maxResults: 500,
      pageToken,
      q: query,
    });

    if (res.data.messages) {
      for (const msg of res.data.messages) {
        if (msg.id) ids.push(msg.id);
      }
    }

    pageToken = res.data.nextPageToken || undefined;
  } while (pageToken);

  return ids;
}

async function fetchAndStoreMessage(
  api: gmail_v1.Gmail,
  accountId: string,
  gmailId: string
): Promise<boolean> {
  // Skip if already stored
  const existing = getMessageByGmailId(accountId, gmailId);
  if (existing) return false;

  const res = await api.users.messages.get({
    userId: "me",
    id: gmailId,
    format: "full",
  });

  const msg = res.data;
  const headers = msg.payload?.headers;

  const { text, html } = extractBody(msg.payload);
  const attachments = extractAttachments(msg.payload);
  const labels = msg.labelIds || [];

  const messageData: MessageData = {
    accountId,
    gmailId: msg.id!,
    threadId: msg.threadId || null,
    from: getHeader(headers, "From"),
    to: getHeader(headers, "To"),
    cc: getHeader(headers, "Cc"),
    bcc: getHeader(headers, "Bcc"),
    subject: getHeader(headers, "Subject"),
    date: getHeader(headers, "Date"),
    snippet: msg.snippet || null,
    bodyText: text,
    bodyHtml: html,
    labels,
    isRead: !labels.includes("UNREAD"),
    isStarred: labels.includes("STARRED"),
    hasAttachments: attachments.length > 0,
  };

  const messageId = insertMessage(messageData);

  for (const att of attachments) {
    insertAttachment(messageId, att.filename, att.mimeType, att.size);
  }

  return true;
}

async function syncAccount(
  email: string,
  options: SyncOptions
): Promise<{ synced: number; total: number }> {
  const account = getAccountByEmail(email);
  if (!account) {
    throw new Error(`Account ${email} not found. Run 'defeatemails connect' first.`);
  }

  const client = getAuthenticatedClient(email);
  const api = gmail({ version: "v1", auth: client });

  const logId = startSyncLog(account.id);
  let synced = 0;

  try {
    // Get all message IDs
    console.log(`  Fetching message list...`);
    const messageIds = await fetchAllMessageIds(api);
    const total = messageIds.length;
    console.log(`  Found ${total} messages`);

    // Fetch each message
    for (let i = 0; i < messageIds.length; i++) {
      try {
        const isNew = await fetchAndStoreMessage(api, account.id, messageIds[i]);
        if (isNew) synced++;

        // Progress every 100 messages
        if ((i + 1) % 100 === 0 || i === messageIds.length - 1) {
          const pct = Math.round(((i + 1) / total) * 100);
          console.log(`  Progress: ${i + 1}/${total} (${pct}%) — ${synced} new`);
        }

        // Rate limiting: small delay every 50 requests
        if ((i + 1) % 50 === 0) {
          await new Promise((r) => setTimeout(r, 200));
        }
      } catch (err: any) {
        // Rate limit hit — back off and retry
        if (err.code === 429) {
          console.log(`  Rate limited, waiting 10s...`);
          await new Promise((r) => setTimeout(r, 10_000));
          i--; // Retry this message
          continue;
        }
        console.error(`  Error fetching message ${messageIds[i]}: ${err.message}`);
      }
    }

    // Update account sync state
    // Get the latest historyId from the profile
    const profile = await api.users.getProfile({ userId: "me" });
    const historyId = profile.data.historyId || "";
    updateAccountSync(account.id, historyId);

    finishSyncLog(logId, synced, "completed");
    return { synced, total };
  } catch (err: any) {
    finishSyncLog(logId, synced, "failed");
    throw err;
  }
}

export async function runSync(options: SyncOptions = {}): Promise<void> {
  const accounts = options.account
    ? [getAccountByEmail(options.account)].filter(Boolean)
    : getAllAccounts();

  if (accounts.length === 0) {
    console.log("No accounts connected. Run 'defeatemails connect' first.");
    return;
  }

  console.log(`\nSyncing ${accounts.length} account(s)...\n`);

  for (const account of accounts) {
    if (!account) continue;
    console.log(`[${account.email}]`);
    try {
      const { synced, total } = await syncAccount(account.email, options);
      console.log(`  Done: ${synced} new messages (${total} total in Gmail)\n`);
    } catch (err: any) {
      console.error(`  Failed: ${err.message}\n`);
    }
  }

  console.log("Sync complete.");
}

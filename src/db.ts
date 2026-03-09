import Database from "better-sqlite3";
import { randomUUID } from "crypto";
import { existsSync, mkdirSync } from "fs";
import { dirname } from "path";

const DB_PATH = "./data/defeatemails.db";

let db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (db) return db;

  const dir = dirname(DB_PATH);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

  db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  createTables(db);
  return db;
}

function createTables(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT,
      last_sync TEXT,
      history_id TEXT
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      gmail_id TEXT NOT NULL,
      thread_id TEXT,
      from_address TEXT,
      to_address TEXT,
      cc TEXT,
      bcc TEXT,
      subject TEXT,
      date TEXT,
      snippet TEXT,
      body_text TEXT,
      body_html TEXT,
      labels TEXT,
      is_read INTEGER DEFAULT 0,
      is_starred INTEGER DEFAULT 0,
      has_attachments INTEGER DEFAULT 0,
      FOREIGN KEY (account_id) REFERENCES accounts(id),
      UNIQUE(account_id, gmail_id)
    );

    CREATE TABLE IF NOT EXISTS attachments (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL,
      filename TEXT,
      mime_type TEXT,
      size INTEGER,
      FOREIGN KEY (message_id) REFERENCES messages(id)
    );

    CREATE TABLE IF NOT EXISTS sync_log (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      messages_synced INTEGER DEFAULT 0,
      status TEXT DEFAULT 'running',
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );
  `);

  // Indexes for fast queries
  const indexes = [
    "CREATE INDEX IF NOT EXISTS idx_messages_account ON messages(account_id)",
    "CREATE INDEX IF NOT EXISTS idx_messages_gmail_id ON messages(gmail_id)",
    "CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_id)",
    "CREATE INDEX IF NOT EXISTS idx_messages_from ON messages(from_address)",
    "CREATE INDEX IF NOT EXISTS idx_messages_date ON messages(date)",
    "CREATE INDEX IF NOT EXISTS idx_messages_subject ON messages(subject)",
    "CREATE INDEX IF NOT EXISTS idx_attachments_message ON attachments(message_id)",
    "CREATE INDEX IF NOT EXISTS idx_sync_log_account ON sync_log(account_id)",
  ];
  for (const idx of indexes) {
    db.exec(idx);
  }
}

// --- Account helpers ---

export function insertAccount(email: string, name: string): string {
  const db = getDb();
  const id = randomUUID();
  db.prepare(
    "INSERT INTO accounts (id, email, name) VALUES (?, ?, ?)"
  ).run(id, email, name);
  return id;
}

export function getAccountByEmail(email: string) {
  const db = getDb();
  return db.prepare("SELECT * FROM accounts WHERE email = ?").get(email) as
    | { id: string; email: string; name: string; last_sync: string | null; history_id: string | null }
    | undefined;
}

export function getAllAccounts() {
  const db = getDb();
  return db.prepare("SELECT * FROM accounts ORDER BY email").all() as Array<{
    id: string;
    email: string;
    name: string;
    last_sync: string | null;
    history_id: string | null;
  }>;
}

export function updateAccountSync(accountId: string, historyId: string) {
  const db = getDb();
  db.prepare(
    "UPDATE accounts SET last_sync = ?, history_id = ? WHERE id = ?"
  ).run(new Date().toISOString(), historyId, accountId);
}

export function removeAccount(accountId: string) {
  const db = getDb();
  db.prepare("DELETE FROM attachments WHERE message_id IN (SELECT id FROM messages WHERE account_id = ?)").run(accountId);
  db.prepare("DELETE FROM messages WHERE account_id = ?").run(accountId);
  db.prepare("DELETE FROM sync_log WHERE account_id = ?").run(accountId);
  db.prepare("DELETE FROM accounts WHERE id = ?").run(accountId);
}

// --- Message helpers ---

export interface MessageData {
  accountId: string;
  gmailId: string;
  threadId: string | null;
  from: string | null;
  to: string | null;
  cc: string | null;
  bcc: string | null;
  subject: string | null;
  date: string | null;
  snippet: string | null;
  bodyText: string | null;
  bodyHtml: string | null;
  labels: string[];
  isRead: boolean;
  isStarred: boolean;
  hasAttachments: boolean;
}

export function insertMessage(msg: MessageData): string {
  const db = getDb();
  const id = randomUUID();
  db.prepare(`
    INSERT OR REPLACE INTO messages
    (id, account_id, gmail_id, thread_id, from_address, to_address, cc, bcc,
     subject, date, snippet, body_text, body_html, labels, is_read, is_starred, has_attachments)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    msg.accountId,
    msg.gmailId,
    msg.threadId,
    msg.from,
    msg.to,
    msg.cc,
    msg.bcc,
    msg.subject,
    msg.date,
    msg.snippet,
    msg.bodyText,
    msg.bodyHtml,
    JSON.stringify(msg.labels),
    msg.isRead ? 1 : 0,
    msg.isStarred ? 1 : 0,
    msg.hasAttachments ? 1 : 0
  );
  return id;
}

export function getMessageByGmailId(accountId: string, gmailId: string) {
  const db = getDb();
  return db.prepare(
    "SELECT * FROM messages WHERE account_id = ? AND gmail_id = ?"
  ).get(accountId, gmailId);
}

export function getMessageCount(accountId?: string): number {
  const db = getDb();
  if (accountId) {
    const row = db.prepare("SELECT COUNT(*) as count FROM messages WHERE account_id = ?").get(accountId) as { count: number };
    return row.count;
  }
  const row = db.prepare("SELECT COUNT(*) as count FROM messages").get() as { count: number };
  return row.count;
}

// --- Attachment helpers ---

export function insertAttachment(messageId: string, filename: string | null, mimeType: string | null, size: number | null): string {
  const db = getDb();
  const id = randomUUID();
  db.prepare(
    "INSERT INTO attachments (id, message_id, filename, mime_type, size) VALUES (?, ?, ?, ?, ?)"
  ).run(id, messageId, filename, mimeType, size);
  return id;
}

// --- Sync log helpers ---

export function startSyncLog(accountId: string): string {
  const db = getDb();
  const id = randomUUID();
  db.prepare(
    "INSERT INTO sync_log (id, account_id, started_at, status) VALUES (?, ?, ?, 'running')"
  ).run(id, accountId, new Date().toISOString());
  return id;
}

export function finishSyncLog(logId: string, messagesSynced: number, status: "completed" | "failed" | "interrupted") {
  const db = getDb();
  db.prepare(
    "UPDATE sync_log SET finished_at = ?, messages_synced = ?, status = ? WHERE id = ?"
  ).run(new Date().toISOString(), messagesSynced, status, logId);
}

export function getLastSync(accountId: string) {
  const db = getDb();
  return db.prepare(
    "SELECT * FROM sync_log WHERE account_id = ? ORDER BY started_at DESC LIMIT 1"
  ).get(accountId) as { id: string; started_at: string; finished_at: string | null; messages_synced: number; status: string } | undefined;
}

export function closeDb() {
  if (db) {
    db.close();
    db = null;
  }
}

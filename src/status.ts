import { getAllAccounts, getMessageCount, getLastSync, getDb } from "./db.js";
import { existsSync, statSync } from "fs";

export function showStatus() {
  const accounts = getAllAccounts();

  if (accounts.length === 0) {
    console.log("\nNo accounts connected. Run 'defeatemails connect' to add a Gmail account.\n");
    return;
  }

  console.log(`\n  DefeatEmails — ${accounts.length} account(s)\n`);
  console.log("  " + "─".repeat(70));

  let totalMessages = 0;

  for (const account of accounts) {
    const count = getMessageCount(account.id);
    totalMessages += count;
    const lastSync = getLastSync(account.id);

    console.log(`  ${account.email}`);
    console.log(`    Messages: ${count.toLocaleString()}`);
    if (lastSync) {
      console.log(`    Last sync: ${lastSync.started_at} (${lastSync.status})`);
      if (lastSync.messages_synced > 0) {
        console.log(`    Last fetched: ${lastSync.messages_synced.toLocaleString()} new`);
      }
    } else {
      console.log(`    Last sync: never`);
    }
    console.log();
  }

  console.log("  " + "─".repeat(70));
  console.log(`  Total: ${totalMessages.toLocaleString()} messages across ${accounts.length} accounts`);

  // DB file size
  const dbPath = "./data/defeatemails.db";
  if (existsSync(dbPath)) {
    const stats = statSync(dbPath);
    const sizeMb = (stats.size / 1024 / 1024).toFixed(1);
    console.log(`  Database: ${sizeMb} MB`);
  }

  console.log();
}

export function showAccounts() {
  const accounts = getAllAccounts();

  if (accounts.length === 0) {
    console.log("\nNo accounts connected.\n");
    return;
  }

  console.log(`\n  Connected accounts:\n`);
  for (const account of accounts) {
    const count = getMessageCount(account.id);
    console.log(`    ${account.email} — ${count.toLocaleString()} messages`);
  }
  console.log();
}

export function exportCsv(outputPath: string = "./data/defeatemails-export.csv") {
  const db = getDb();
  const messages = db.prepare(`
    SELECT
      m.gmail_id,
      a.email as account,
      m.from_address,
      m.to_address,
      m.subject,
      m.date,
      m.snippet,
      m.labels,
      m.is_read,
      m.is_starred,
      m.has_attachments
    FROM messages m
    JOIN accounts a ON m.account_id = a.id
    ORDER BY m.date DESC
  `).all() as Array<Record<string, any>>;

  if (messages.length === 0) {
    console.log("\nNo messages to export. Run 'defeatemails sync' first.\n");
    return;
  }

  const headers = ["gmail_id", "account", "from_address", "to_address", "subject", "date", "snippet", "labels", "is_read", "is_starred", "has_attachments"];

  const escCsv = (val: any): string => {
    if (val === null || val === undefined) return "";
    const str = String(val);
    if (str.includes(",") || str.includes('"') || str.includes("\n")) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines = [headers.join(",")];
  for (const row of messages) {
    lines.push(headers.map((h) => escCsv(row[h])).join(","));
  }

  const { writeFileSync } = require("fs");
  writeFileSync(outputPath, lines.join("\n"));
  console.log(`\nExported ${messages.length.toLocaleString()} messages to ${outputPath}\n`);
}

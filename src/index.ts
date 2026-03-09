#!/usr/bin/env node

import { Command } from "commander";
import { connectAccount, deleteToken } from "./auth.js";
import { insertAccount, getAccountByEmail, removeAccount, closeDb } from "./db.js";
import { runSync } from "./sync.js";
import { showStatus, showAccounts, exportCsv } from "./status.js";

const program = new Command();

program
  .name("defeatemails")
  .description("Connect to 10+ Gmail accounts, pull all email data locally for AI analysis")
  .version("1.0.0");

program
  .command("connect")
  .description("Connect a Gmail account via OAuth2")
  .action(async () => {
    try {
      const { email, name } = await connectAccount();

      // Save to DB if not already there
      const existing = getAccountByEmail(email);
      if (!existing) {
        insertAccount(email, name);
        console.log(`Account saved: ${email}`);
      } else {
        console.log(`Account already connected: ${email} (token refreshed)`);
      }
    } catch (err: any) {
      console.error(`Error: ${err.message}`);
      process.exit(1);
    } finally {
      closeDb();
    }
  });

program
  .command("sync")
  .description("Sync emails from all connected accounts")
  .option("--full", "Full re-sync (ignore previous sync state)")
  .option("--account <email>", "Sync a specific account only")
  .action(async (opts) => {
    try {
      await runSync({
        full: opts.full,
        account: opts.account,
      });
    } catch (err: any) {
      console.error(`Error: ${err.message}`);
      process.exit(1);
    } finally {
      closeDb();
    }
  });

program
  .command("status")
  .description("Show sync status for all accounts")
  .action(() => {
    try {
      showStatus();
    } finally {
      closeDb();
    }
  });

program
  .command("accounts")
  .description("List connected accounts")
  .action(() => {
    try {
      showAccounts();
    } finally {
      closeDb();
    }
  });

program
  .command("remove <email>")
  .description("Remove a connected account and its data")
  .action((email: string) => {
    try {
      const account = getAccountByEmail(email);
      if (!account) {
        console.log(`Account not found: ${email}`);
        process.exit(1);
      }
      removeAccount(account.id);
      deleteToken(email);
      console.log(`Removed: ${email}`);
    } catch (err: any) {
      console.error(`Error: ${err.message}`);
      process.exit(1);
    } finally {
      closeDb();
    }
  });

program
  .command("export")
  .description("Export messages to CSV")
  .option("-o, --output <path>", "Output file path", "./data/defeatemails-export.csv")
  .action((opts) => {
    try {
      exportCsv(opts.output);
    } finally {
      closeDb();
    }
  });

program.parse();

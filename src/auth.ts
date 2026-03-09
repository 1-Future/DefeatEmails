import { OAuth2Client } from "google-auth-library";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { join } from "path";
import { createServer } from "http";

const TOKENS_DIR = "./tokens";
const CREDENTIALS_PATH = "./credentials.json";
const SCOPES = [
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.readonly",
];
const REDIRECT_PORT = 3456;
const REDIRECT_URI = `http://localhost:${REDIRECT_PORT}`;

interface Credentials {
  installed?: {
    client_id: string;
    client_secret: string;
    redirect_uris: string[];
  };
  web?: {
    client_id: string;
    client_secret: string;
    redirect_uris: string[];
  };
}

interface TokenData {
  access_token: string;
  refresh_token: string;
  scope: string;
  token_type: string;
  expiry_date: number;
}

function loadCredentials(): { clientId: string; clientSecret: string } {
  if (!existsSync(CREDENTIALS_PATH)) {
    throw new Error(
      `Missing ${CREDENTIALS_PATH}. Download OAuth2 credentials from Google Cloud Console and place them in the project root.`
    );
  }
  const raw = JSON.parse(readFileSync(CREDENTIALS_PATH, "utf-8")) as Credentials;
  const creds = raw.installed || raw.web;
  if (!creds) {
    throw new Error("Invalid credentials.json — expected 'installed' or 'web' key.");
  }
  return { clientId: creds.client_id, clientSecret: creds.client_secret };
}

function getTokenPath(email: string): string {
  return join(TOKENS_DIR, `${email.replace(/[^a-zA-Z0-9@.]/g, "_")}.json`);
}

function ensureTokensDir() {
  if (!existsSync(TOKENS_DIR)) mkdirSync(TOKENS_DIR, { recursive: true });
}

export function saveToken(email: string, token: TokenData) {
  ensureTokensDir();
  writeFileSync(getTokenPath(email), JSON.stringify(token, null, 2));
}

export function loadToken(email: string): TokenData | null {
  const path = getTokenPath(email);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf-8")) as TokenData;
}

export function deleteToken(email: string) {
  const path = getTokenPath(email);
  if (existsSync(path)) {
    const { unlinkSync } = require("fs");
    unlinkSync(path);
  }
}

export function createOAuth2Client(): OAuth2Client {
  const { clientId, clientSecret } = loadCredentials();
  return new OAuth2Client(clientId, clientSecret, REDIRECT_URI);
}

export function getAuthenticatedClient(email: string): OAuth2Client {
  const client = createOAuth2Client();
  const token = loadToken(email);
  if (!token) {
    throw new Error(`No token found for ${email}. Run 'defeatemails connect' first.`);
  }
  client.setCredentials(token);

  // Auto-refresh on token expiry
  client.on("tokens", (newTokens) => {
    const existing = loadToken(email);
    if (existing) {
      const merged = { ...existing, ...newTokens } as TokenData;
      saveToken(email, merged);
    }
  });

  return client;
}

export async function connectAccount(): Promise<{ email: string; name: string }> {
  const client = createOAuth2Client();

  const authUrl = client.generateAuthUrl({
    access_type: "offline",
    scope: SCOPES,
    prompt: "consent",
  });

  console.log("\nOpen this URL in your browser to authorize:\n");
  console.log(authUrl);
  console.log("\nWaiting for authorization...\n");

  // Start local server to catch the OAuth callback
  const code = await new Promise<string>((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url || "", REDIRECT_URI);
      const code = url.searchParams.get("code");
      const error = url.searchParams.get("error");

      if (error) {
        res.writeHead(400, { "Content-Type": "text/html" });
        res.end(`<h1>Authorization failed</h1><p>${error}</p>`);
        server.close();
        reject(new Error(`Authorization failed: ${error}`));
        return;
      }

      if (code) {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(
          "<h1>DefeatEmails - Authorized!</h1><p>You can close this tab.</p>"
        );
        server.close();
        resolve(code);
        return;
      }

      res.writeHead(404);
      res.end();
    });

    server.listen(REDIRECT_PORT, () => {
      // Server ready, waiting for callback
    });

    // Timeout after 2 minutes
    setTimeout(() => {
      server.close();
      reject(new Error("Authorization timed out after 2 minutes."));
    }, 120_000);
  });

  // Exchange code for tokens
  const { tokens } = await client.getToken(code);
  client.setCredentials(tokens);

  // Get user profile to find email
  const { gmail } = await import("@googleapis/gmail");
  const api = gmail({ version: "v1", auth: client });
  const profile = await api.users.getProfile({ userId: "me" });
  const email = profile.data.emailAddress!;
  const name = email.split("@")[0];

  // Save token
  saveToken(email, tokens as TokenData);

  console.log(`Connected: ${email}`);
  return { email, name };
}

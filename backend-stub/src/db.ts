import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DB_PATH = process.env.DATABASE_PATH
  ? path.resolve(process.cwd(), process.env.DATABASE_PATH)
  : path.resolve(__dirname, '..', 'volt.db');

export const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Inline schema / migrations --------------------------------------------------

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    store_name TEXT NOT NULL,
    credits INTEGER NOT NULL DEFAULT 100,
    plan TEXT NOT NULL DEFAULT 'free',
    byok_provider TEXT,
    byok_key_encrypted TEXT,
    byok_key_iv TEXT,
    byok_key_preview TEXT,
    terms_accepted_at TEXT,
    preferences_json TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    buyer_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    model TEXT,
    was_edited INTEGER NOT NULL DEFAULT 0,
    final_text TEXT,
    feedback_action TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_messages_user_buyer
    ON messages (user_id, buyer_id, created_at DESC);

  CREATE INDEX IF NOT EXISTS idx_messages_feedback
    ON messages (user_id, buyer_id, feedback_action, created_at DESC);

  CREATE TABLE IF NOT EXISTS banners (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    subtitle TEXT,
    cta_text TEXT,
    cta_url TEXT,
    variant TEXT NOT NULL DEFAULT 'announcement',
    dismissible INTEGER NOT NULL DEFAULT 1,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
`);

// Shared row types ------------------------------------------------------------

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  store_name: string;
  credits: number;
  plan: string;
  byok_provider: string | null;
  byok_key_encrypted: string | null;
  byok_key_iv: string | null;
  byok_key_preview: string | null;
  terms_accepted_at: string | null;
  preferences_json: string | null;
  created_at: string;
}

export interface MessageRow {
  id: string;
  user_id: string;
  buyer_id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  model: string | null;
  was_edited: number;
  final_text: string | null;
  feedback_action: 'accepted' | 'edited' | 'rejected' | null;
  created_at: string;
}

export interface BannerRow {
  id: string;
  title: string;
  subtitle: string | null;
  cta_text: string | null;
  cta_url: string | null;
  variant: string;
  dismissible: number;
  active: number;
  created_at: string;
}

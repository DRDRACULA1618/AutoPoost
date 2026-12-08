import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const demos = [
  ['demo-main', 'Atelier Créatif', '@ateliercreatif', 'AC'],
  ['demo-studio', 'Studio Horizon', '@studiohorizon', 'SH'],
];

export function openStore(config) {
  mkdirSync(config.directory, { recursive: true, mode: 0o700 });
  const media = join(config.directory, 'uploads');
  mkdirSync(media, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(config.directory, 'autopoost.sqlite'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS channels (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, handle TEXT NOT NULL,
      initials TEXT NOT NULL, token TEXT, connected INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY, created_at TEXT NOT NULL, title TEXT NOT NULL,
      description TEXT NOT NULL, privacy TEXT NOT NULL, made_for_kids INTEGER NOT NULL,
      filename TEXT NOT NULL, mime TEXT NOT NULL, bytes INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS targets (
      job_id TEXT NOT NULL REFERENCES jobs(id), channel_id TEXT NOT NULL REFERENCES channels(id),
      name TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'queued', video_id TEXT, error TEXT,
      PRIMARY KEY (job_id, channel_id)
    );
    CREATE TABLE IF NOT EXISTS oauth_states (
      state TEXT PRIMARY KEY, session_id TEXT NOT NULL, verifier TEXT NOT NULL, expires INTEGER NOT NULL
    );
  `);
  if (config.demo) {
    const insert = db.prepare('INSERT OR IGNORE INTO channels(id, name, handle, initials) VALUES (?, ?, ?, ?)');
    for (const row of demos) insert.run(...row);
  }
  return { db, media };
}

export function sealToken(token, key, channelId) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(channelId));
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}

export function openToken(sealed, key, channelId) {
  const value = Buffer.from(sealed, 'base64url');
  const cipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
  cipher.setAAD(Buffer.from(channelId));
  cipher.setAuthTag(value.subarray(12, 28));
  return Buffer.concat([cipher.update(value.subarray(28)), cipher.final()]).toString('utf8');
}

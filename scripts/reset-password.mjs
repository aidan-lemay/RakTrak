#!/usr/bin/env node
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const [emailArg, password] = process.argv.slice(2);

if (!emailArg || !password) {
  console.error('Usage: node scripts/reset-password.mjs <email> <new-password>');
  console.error('The new password must be at least 8 characters.');
  process.exit(1);
}
if (password.length < 8) {
  console.error('Password must be at least 8 characters.');
  process.exit(1);
}

const dataDir = process.env.DATA_DIR || './data';
const dbFile = path.join(dataDir, 'raktrak.db');
if (!fs.existsSync(dbFile)) {
  console.error(`Database not found at ${dbFile}. Set DATA_DIR if your data lives elsewhere.`);
  process.exit(1);
}

const email = emailArg.trim().toLowerCase();
const db = new DatabaseSync(dbFile);
db.exec('PRAGMA foreign_keys = ON;');
const user = db.prepare('SELECT id, email FROM users WHERE email = ?').get(email);
if (!user) {
  console.error(`No account found for ${email}`);
  process.exit(1);
}

const salt = crypto.randomBytes(16);
const hash = crypto.scryptSync(password, salt, 64);
const stored = `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(stored, user.id);
db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
db.close();
console.log(`Password updated for ${user.email}. All sessions were signed out.`);

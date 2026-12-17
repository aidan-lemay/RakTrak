import crypto from 'node:crypto';
import { get, run, tx } from './db';
import { CommandError } from './errors';

export interface User {
  id: number;
  email: string;
  is_admin: boolean;
}

export const SESSION_COOKIE = 'raktrak_session';
const SESSION_DAYS = 30;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function normalizeEmail(email: unknown): string {
  return String(email ?? '').trim().toLowerCase();
}

export function validateEmail(email: string): void {
  if (!EMAIL_RE.test(email) || email.length > 254) {
    throw new CommandError('Enter a valid email address');
  }
}

export function validatePassword(password: string): void {
  if (password.length < 8) throw new CommandError('Password must be at least 8 characters');
  if (password.length > 200) throw new CommandError('Password is too long');
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  try {
    const salt = Buffer.from(parts[1], 'hex');
    const expected = Buffer.from(parts[2], 'hex');
    const actual = crypto.scryptSync(password, salt, expected.length);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function getSetting(key: string): string | undefined {
  return get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [key])?.value;
}

export function setSetting(key: string, value: string): void {
  run(
    'INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, value]
  );
}

export function deleteSetting(key: string): void {
  run('DELETE FROM settings WHERE key = ?', [key]);
}

export function userCount(): number {
  return get<{ c: number }>('SELECT COUNT(*) AS c FROM users')?.c ?? 0;
}

export function hasUsers(): boolean {
  return userCount() > 0;
}

export function allowSignup(): boolean {
  return getSetting('allow_signup') !== '0';
}

function insertUser(email: string, password: string, isAdmin: boolean): User {
  const id = run('INSERT INTO users(email, password_hash, is_admin) VALUES(?, ?, ?)', [
    email,
    hashPassword(password),
    isAdmin ? 1 : 0
  ]).id;
  return { id, email, is_admin: isAdmin };
}

function createAdminFromEnv(): boolean {
  const email = normalizeEmail(process.env.ADMIN_EMAIL);
  const password = process.env.ADMIN_PASSWORD || '';
  if (!email || !password) return false;
  try {
    validateEmail(email);
    validatePassword(password);
  } catch {
    console.error('[RakTrak] ADMIN_EMAIL/ADMIN_PASSWORD are set but invalid (valid email, password >= 8 chars).');
    return false;
  }
  tx(() => {
    insertUser(email, password, true);
    deleteSetting('setup_token_hash');
    setSetting('allow_signup', '1');
  });
  console.log(`[RakTrak] Admin account created from ADMIN_EMAIL: ${email}`);
  return true;
}

/**
 * Called once at server startup.
 * First-run bootstrap is explicit: either ADMIN_EMAIL + ADMIN_PASSWORD env vars,
 * or a one-time token printed to logs and entered at /setup. Signup stays closed
 * until an admin exists.
 */
export function ensureBootstrap(): void {
  if (globalThis.__raktrak_bootstrapped) return;
  globalThis.__raktrak_bootstrapped = true;
  if (hasUsers()) return;
  if (createAdminFromEnv()) return;

  const token = crypto.randomBytes(16).toString('hex');
  setSetting('setup_token_hash', sha256(token));
  console.log(
    `\n[RakTrak] First-run setup required.\n[RakTrak] Setup token: ${token}\n[RakTrak] Open /setup and enter this token to create the admin account.\n`
  );
}

export function completeSetup(token: unknown, emailRaw: unknown, passwordRaw: unknown): User {
  if (hasUsers()) throw new CommandError('This instance is already set up');
  const stored = getSetting('setup_token_hash');
  const candidate = sha256(String(token ?? '').trim());
  if (!stored || !safeEqualHex(stored, candidate)) {
    throw new CommandError('Invalid setup token');
  }
  const email = normalizeEmail(emailRaw);
  const password = String(passwordRaw ?? '');
  validateEmail(email);
  validatePassword(password);
  return tx(() => {
    if (hasUsers()) throw new CommandError('This instance is already set up');
    const user = insertUser(email, password, true);
    deleteSetting('setup_token_hash');
    setSetting('allow_signup', '1');
    return user;
  });
}

export function signup(emailRaw: unknown, passwordRaw: unknown): User {
  if (!hasUsers()) throw new CommandError('Setup is not complete yet', 403);
  if (!allowSignup()) throw new CommandError('Signups are disabled on this instance', 403);
  const email = normalizeEmail(emailRaw);
  const password = String(passwordRaw ?? '');
  validateEmail(email);
  validatePassword(password);
  if (get('SELECT id FROM users WHERE email = ?', [email])) {
    throw new CommandError('An account with that email already exists');
  }
  return insertUser(email, password, false);
}

export function login(emailRaw: unknown, passwordRaw: unknown): User {
  const email = normalizeEmail(emailRaw);
  const password = String(passwordRaw ?? '');
  const row = get<{ id: number; email: string; password_hash: string; is_admin: number }>(
    'SELECT id, email, password_hash, is_admin FROM users WHERE email = ?',
    [email]
  );
  if (!row || !verifyPassword(password, row.password_hash)) {
    throw new CommandError('Invalid email or password', 401);
  }
  return { id: row.id, email: row.email, is_admin: !!row.is_admin };
}

export function getSessionUser(token: string | undefined): User | null {
  if (!token) return null;
  const row = get<{ id: number; email: string; is_admin: number; expires_at: string }>(
    `SELECT u.id, u.email, u.is_admin, s.expires_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?`,
    [sha256(token)]
  );
  if (!row) return null;
  if (row.expires_at <= new Date().toISOString()) {
    run('DELETE FROM sessions WHERE token_hash = ?', [sha256(token)]);
    return null;
  }
  return { id: row.id, email: row.email, is_admin: !!row.is_admin };
}

export function createSession(userId: number): { token: string; expiresAt: string } {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  run('INSERT INTO sessions(user_id, token_hash, expires_at) VALUES(?, ?, ?)', [
    userId,
    sha256(token),
    expires.toISOString()
  ]);
  return { token, expiresAt: expires.toISOString() };
}

export function deleteSession(token: string | undefined): void {
  if (!token) return;
  run('DELETE FROM sessions WHERE token_hash = ?', [sha256(token)]);
}

export function changePassword(
  userId: number,
  currentRaw: unknown,
  nextRaw: unknown,
  keepSessionToken?: string
): void {
  const current = String(currentRaw ?? '');
  const next = String(nextRaw ?? '');
  const row = get<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = ?', [userId]);
  if (!row || !verifyPassword(current, row.password_hash)) {
    throw new CommandError('Current password is incorrect');
  }
  validatePassword(next);
  run('UPDATE users SET password_hash = ? WHERE id = ?', [hashPassword(next), userId]);
  // Keep the current session; drop all other sessions.
  if (keepSessionToken) {
    run('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', [userId, sha256(keepSessionToken)]);
  } else {
    run('DELETE FROM sessions WHERE user_id = ?', [userId]);
  }
}

// Login throttling (in-process; resets on restart).
const attempts = new Map<string, { count: number; resetAt: number }>();

export function checkLoginRate(key: string): void {
  const now = Date.now();
  const entry = attempts.get(key);
  if (entry && entry.resetAt > now && entry.count >= 10) {
    throw new CommandError('Too many attempts. Try again later.', 429);
  }
}

export function noteLoginFailure(key: string): void {
  const now = Date.now();
  const entry = attempts.get(key);
  if (!entry || entry.resetAt <= now) {
    attempts.set(key, { count: 1, resetAt: now + 5 * 60 * 1000 });
  } else {
    entry.count += 1;
  }
}

export function clearLoginFailures(key: string): void {
  attempts.delete(key);
}

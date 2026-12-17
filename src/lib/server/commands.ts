import {
  allowSignup,
  changePassword,
  checkLoginRate,
  clearLoginFailures,
  completeSetup,
  createSession,
  deleteSession,
  login,
  noteLoginFailure,
  setSetting,
  signup,
  type User
} from './auth';
import { CommandError } from './errors';

export interface CommandContext {
  user: User | null;
  ip: string;
  sessionToken?: string;
}

export interface CommandResult {
  data?: unknown;
  session?: { token: string; expiresAt: string };
  clearSession?: boolean;
}

export function asInt(value: unknown, name: string, min = -1_000_000_000, max = 1_000_000_000): number {
  const n = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) {
    throw new CommandError(`Invalid ${name}`);
  }
  return n;
}

export function asOptionalInt(
  value: unknown,
  name: string,
  min = -1_000_000_000,
  max = 1_000_000_000
): number | null {
  if (value === null || value === undefined || value === '') return null;
  return asInt(value, name, min, max);
}

export function asStr(value: unknown, name: string, max = 500): string {
  if (typeof value !== 'string') throw new CommandError(`Invalid ${name}`);
  const s = value.trim();
  if (s.length > max) throw new CommandError(`${name} is too long`);
  return s;
}

export function asRequiredStr(value: unknown, name: string, max = 500): string {
  const s = asStr(value, name, max);
  if (!s) throw new CommandError(`${name} is required`);
  return s;
}

export function asEnum<T extends string>(
  value: unknown,
  name: string,
  allowed: readonly T[]
): T {
  const s = String(value ?? '');
  if (!allowed.includes(s as T)) throw new CommandError(`Invalid ${name}`);
  return s as T;
}

export function asBool(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 'true';
}

export function requireUser(ctx: CommandContext): User {
  if (!ctx.user) throw new CommandError('Sign in required', 401);
  return ctx.user;
}

export function dispatch(
  action: string,
  payload: Record<string, unknown>,
  ctx: CommandContext
): CommandResult {
  switch (action) {
    case 'auth.login': {
      const email = String(payload.email ?? '').trim().toLowerCase();
      const key = `${ctx.ip}|${email}`;
      checkLoginRate(key);
      try {
        const user = login(payload.email, payload.password);
        clearLoginFailures(key);
        return { data: { user }, session: createSession(user.id) };
      } catch (err) {
        if (err instanceof CommandError && err.status === 401) noteLoginFailure(key);
        throw err;
      }
    }
    case 'auth.signup': {
      const user = signup(payload.email, payload.password);
      return { data: { user }, session: createSession(user.id) };
    }
    case 'setup.complete': {
      const user = completeSetup(payload.token, payload.email, payload.password);
      return { data: { user }, session: createSession(user.id) };
    }
    case 'auth.logout': {
      deleteSession(ctx.sessionToken);
      return { data: { ok: true }, clearSession: true };
    }
    case 'auth.changePassword': {
      const user = requireUser(ctx);
      changePassword(user.id, payload.current, payload.next, ctx.sessionToken);
      return { data: { ok: true } };
    }
    case 'settings.allowSignup': {
      const user = requireUser(ctx);
      if (!user.is_admin) throw new CommandError('Admin only', 403);
      setSetting('allow_signup', asBool(payload.allow) ? '1' : '0');
      return { data: { allow_signup: allowSignup() } };
    }
    default:
      throw new CommandError(`Unknown action: ${action}`, 404);
  }
}

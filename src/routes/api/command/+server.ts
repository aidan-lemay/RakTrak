import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { dispatch } from '$lib/server/commands';
import { CommandError } from '$lib/server/errors';
import { SESSION_COOKIE } from '$lib/server/auth';

export const POST: RequestHandler = async ({ request, locals, cookies, url, getClientAddress }) => {
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin) {
    return json({ ok: false, error: 'Cross-origin request rejected' }, { status: 403 });
  }
  const contentType = request.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    return json({ ok: false, error: 'Expected JSON body' }, { status: 415 });
  }
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return json({ ok: false, error: 'Invalid JSON' }, { status: 400 });
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return json({ ok: false, error: 'Expected a JSON object' }, { status: 400 });
  }
  const payload = raw as Record<string, unknown>;
  const action = typeof payload.action === 'string' ? payload.action : '';
  let ip = 'local';
  try {
    ip = getClientAddress();
  } catch {
    // keep fallback
  }
  try {
    const result = dispatch(action, payload, {
      user: locals.user,
      ip,
      sessionToken: cookies.get(SESSION_COOKIE)
    });
    if (result.session) {
      cookies.set(SESSION_COOKIE, result.session.token, {
        path: '/',
        httpOnly: true,
        sameSite: 'lax',
        secure: url.protocol === 'https:',
        expires: new Date(result.session.expiresAt),
        maxAge: 30 * 24 * 60 * 60
      });
    }
    if (result.clearSession) {
      cookies.delete(SESSION_COOKIE, { path: '/' });
    }
    return json({ ok: true, data: result.data ?? null });
  } catch (err) {
    if (err instanceof CommandError) {
      return json({ ok: false, error: err.message }, { status: err.status });
    }
    console.error(`[RakTrak] command "${action}" failed:`, err);
    return json({ ok: false, error: 'Internal server error' }, { status: 500 });
  }
};

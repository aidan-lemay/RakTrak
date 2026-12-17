import type { Handle } from '@sveltejs/kit';
import { building } from '$app/environment';
import { SESSION_COOKIE, ensureBootstrap, getSessionUser } from '$lib/server/auth';

if (!building) ensureBootstrap();

export const handle: Handle = async ({ event, resolve }) => {
  const token = event.cookies.get(SESSION_COOKIE);
  event.locals.user = getSessionUser(token);
  return resolve(event);
};

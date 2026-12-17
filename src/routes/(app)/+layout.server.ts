import { redirect } from '@sveltejs/kit';
import { hasUsers } from '$lib/server/auth';
import { getWorkspace } from '$lib/server/queries';

export const load = ({ locals, url }) => {
  if (!hasUsers()) throw redirect(302, '/setup');
  if (!locals.user) throw redirect(302, `/login?next=${encodeURIComponent(url.pathname + url.search)}`);
  return {
    user: locals.user,
    workspace: getWorkspace(locals.user.id),
    origin: url.origin
  };
};

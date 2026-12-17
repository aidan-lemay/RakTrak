import { redirect } from '@sveltejs/kit';
import { hasUsers } from '$lib/server/auth';

export const load = ({ locals }) => {
  if (!hasUsers()) throw redirect(302, '/setup');
  if (!locals.user) throw redirect(302, '/login');
  throw redirect(302, '/racks');
};

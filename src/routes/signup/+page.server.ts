import { redirect } from '@sveltejs/kit';
import { allowSignup, hasUsers } from '$lib/server/auth';

export const load = ({ locals }) => {
  if (!hasUsers()) throw redirect(302, '/setup');
  if (locals.user) throw redirect(302, '/racks');
  return { allowSignup: allowSignup() };
};

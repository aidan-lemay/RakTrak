import { redirect } from '@sveltejs/kit';
import { hasUsers } from '$lib/server/auth';

export const load = () => {
  if (hasUsers()) throw redirect(302, '/login');
  return {};
};

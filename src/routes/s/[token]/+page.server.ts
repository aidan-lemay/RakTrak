import { error } from '@sveltejs/kit';
import { getPublicShare } from '$lib/server/public';

export const load = ({ params }) => {
  const data = getPublicShare(params.token);
  if (!data) throw error(404, 'This share link is invalid, expired, or revoked.');
  return data;
};

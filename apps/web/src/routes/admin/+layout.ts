import { redirect } from '@sveltejs/kit';
import type { LayoutLoad } from './$types';

export const load: LayoutLoad = async ({ parent }) => {
  const { user } = await parent();
  if (!user) redirect(302, '/login');
  if (user.role !== 'admin') redirect(302, '/');
  return {};
};

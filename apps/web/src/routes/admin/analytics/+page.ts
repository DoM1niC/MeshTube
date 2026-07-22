import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

// Analytics wurde in die Admin-Übersicht (/admin) integriert. Alte Links/Lesezeichen
// leiten wir dauerhaft dorthin um.
export const load: PageLoad = () => {
  redirect(308, '/admin');
};

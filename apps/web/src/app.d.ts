// Siehe https://svelte.dev/docs/kit/types#app.d.ts
declare global {
  namespace App {
    interface Error {
      message: string;
      // 'no-access': Die Seite existiert womöglich, ist für diesen Betrachter
      // aber gesperrt (privates/eingeschränktes Video). +error.svelte zeigt
      // dafür ein Schloss statt der 404-Grafik.
      code?: 'no-access';
    }
    // interface Locals {}
    // interface PageData {}
    // interface PageState {}
    // interface Platform {}
  }
}

export {};

import { defineEnvVars } from '@sveltejs/kit/env';

// Umgebungsvariablen des Web-Servers. Gelesen beim START, nicht beim Build —
// dasselbe Image läuft hinter jeder Instanz (Docker, systemd, E2E).
export const variables = defineEnvVars({
  API_URL: {
    description: 'Interne Adresse des API-Servers (SSR-Proxy für /api, /media, /ap …)',
    schema: (value) => value || 'http://localhost:3000',
  },
});

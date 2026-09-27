import os from 'node:os';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

// Sicherheitsnetz: Jede App bekommt in createTestApp() eine eigene Wegwerf-DB.
// Importiert ein Test aber vorher (statisch) ein Modul, das env.ts lädt, gälte
// sonst der Standard ./data/meshtube.db — die ENTWICKLUNGS-Datenbank. Mit diesen
// Werten landet so ein Versehen in einer Wegwerf-Datei statt in echten Daten.
const scratch = path.join(os.tmpdir(), `meshtube-test-guard-${process.pid}`);

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20_000,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: `file:${scratch}.db`,
      MEDIA_DIR: `${scratch}-media`,
    },
  },
});

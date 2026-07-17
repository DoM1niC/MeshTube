import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [tailwindcss(), sveltekit()],
  server: {
    // API-Aufrufe im Dev-Modus an den Fastify-Server weiterleiten
    proxy: {
      // ws: true → auch die Livechat-WebSocket (/api/v1/chat/:streamId) weiterreichen
      '/api': { target: 'http://localhost:3000', ws: true },
      '/media': 'http://localhost:3000',
      '/ap': 'http://localhost:3000',
      '/.well-known': 'http://localhost:3000',
      '/nodeinfo': 'http://localhost:3000',
    },
  },
});

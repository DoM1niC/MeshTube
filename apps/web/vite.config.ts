import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [tailwindcss(), sveltekit()],
  server: {
    // Im LAN lauschen (0.0.0.0), damit der Dev-Server von echten Geräten
    // erreichbar ist (z. B. iPhone/Android unter http://10.4.0.2:5173).
    host: true,
    proxy: {
      // ws: true → auch die Livechat-WebSocket (/api/v1/chat/:streamId) weiterreichen
      '/api': { target: 'http://localhost:3000', ws: true },
      '/media': 'http://localhost:3000',
      '/ap': 'http://localhost:3000',
      '/.well-known': 'http://localhost:3000',
      '/nodeinfo': 'http://localhost:3000',
      '/robots.txt': 'http://localhost:3000',
      '/sitemap.xml': 'http://localhost:3000',
      '/sitemaps': 'http://localhost:3000',
    },
  },
});

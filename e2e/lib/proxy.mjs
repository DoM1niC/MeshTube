// Vorgeschalteter Proxy wie in Produktion (deploy/Caddyfile): API, Medien und
// Föderation gehen direkt an den API-Server, alles andere an den Web-Server.
//
// Ohne ihn liefe /api über den SSR-Proxy des Web-Servers (hooks.server.ts) —
// der kann keine WebSocket-Upgrades, Cast/Chat/Watch Party brächen im Test ab.
import http from 'node:http';
import net from 'node:net';

const API_PATHS = /^\/(?:api|media|ap)\/|^\/\.well-known\/webfinger|^\/nodeinfo\//;

export function startFrontProxy({ port, apiPort, webPort }) {
  const targetPort = (url) => (API_PATHS.test(url ?? '') ? apiPort : webPort);

  const server = http.createServer((req, res) => {
    const upstream = http.request(
      {
        host: '127.0.0.1',
        port: targetPort(req.url),
        method: req.method,
        path: req.url,
        headers: { ...req.headers, 'x-forwarded-proto': 'http' },
      },
      (response) => {
        res.writeHead(response.statusCode ?? 502, response.rawHeaders);
        response.pipe(res);
      },
    );
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  });

  // WebSockets: Anfrage unverändert weiterreichen, danach nur noch Bytes pumpen
  server.on('upgrade', (req, socket, head) => {
    const upstream = net.connect(targetPort(req.url), '127.0.0.1', () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      }
      upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head?.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  });

  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

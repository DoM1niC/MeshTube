import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers.js';

const TOKEN = 'metrics-token-nur-fuer-tests-123';

describe('GET /metrics', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    // Vor createTestApp: env.ts liest die Umgebung beim ersten Import
    process.env.METRICS_TOKEN = TOKEN;
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('verlangt den Token', async () => {
    const none = await app.inject({ method: 'GET', url: '/metrics' });
    expect(none.statusCode).toBe(401);
    const wrong = await app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: `Bearer ${TOKEN}x` },
    });
    expect(wrong.statusCode).toBe(401);
  });

  it('liefert das Textformat mit Routen-Vorlagen statt echter URLs', async () => {
    await app.inject({ method: 'GET', url: '/api/v1/videos/0190abcd-0000-7000-8000-000000000000' });
    const res = await app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain; version=0.0.4');
    const body = res.body;
    expect(body).toContain('# TYPE meshtube_http_requests_total counter');
    expect(body).toMatch(
      /meshtube_http_requests_total\{method="GET",route="\/api\/v1\/videos\/:id",status="404"\} 1/,
    );
    expect(body).not.toContain('0190abcd-0000');
    expect(body).toMatch(/meshtube_http_request_duration_seconds_bucket\{[^}]*le="\+Inf"\} \d+/);
    expect(body).toContain('meshtube_up 1');
    expect(body).toMatch(/meshtube_runners\{state="online"\} 0/);
    expect(body).toMatch(/nodejs_eventloop_lag_p99_seconds \d/);
  });
});

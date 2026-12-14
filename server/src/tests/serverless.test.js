import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createServerlessHandler } from '../serverless.js';
import { useSeededDb, EMAIL } from './helpers.js';
import { DEMO_PASSWORD } from '../seed/seed.js';

// The Vercel entry point (api/index.mjs) uses this handler instead of index.js + listen().
useSeededDb();

describe('serverless handler (Vercel)', () => {
  it('connects on the first request only and then serves the API', async () => {
    let connects = 0;
    const handler = createServerlessHandler({ checkEnv: () => {}, connect: async () => { connects += 1; } });
    expect((await request(handler).get('/api/health')).body).toEqual({ status: 'ok' });
    const res = await request(handler).post('/api/v1/auth/login').send({ email: EMAIL.MGT, password: DEMO_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.headers['set-cookie'][0]).toMatch(/^st_session=/);
    expect(connects).toBe(1);
  });

  it('answers 503 when the database is unreachable and retries on the next request', async () => {
    let attempts = 0;
    const handler = createServerlessHandler({
      checkEnv: () => {},
      connect: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('connection refused');
      },
    });
    const first = await request(handler).get('/api/health');
    expect(first.status).toBe(503);
    expect(first.body.error.code).toBe('SERVICE_UNAVAILABLE');
    expect((await request(handler).get('/api/health')).status).toBe(200);
    expect(attempts).toBe(2);
  });

  it('reports missing environment variables as 503 instead of crashing the function', async () => {
    const handler = createServerlessHandler({
      checkEnv: () => { throw new Error('Missing environment variables: DATABASE_URL'); },
      connect: async () => {},
    });
    expect((await request(handler).get('/api/health')).status).toBe(503);
  });
});

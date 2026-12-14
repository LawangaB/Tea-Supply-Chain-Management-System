import { env, assertEnv } from './config/env.js';
import { connectDb } from './config/db.js';
import { createApp } from './app.js';

/**
 * Request handler for serverless hosts (Vercel Functions, see /api/index.mjs and /vercel.json).
 *
 * `npm start` (index.js) connects once and calls listen(). A serverless host starts the module itself and
 * hands it requests, so here the database connection is opened lazily on the first request and reused by
 * every later request served by the same instance. A failed connection is not cached: the next request
 * retries instead of the instance staying broken.
 */
export function createServerlessHandler({ checkEnv = assertEnv, connect = connectDb, poolSize = env.serverlessPoolSize } = {}) {
  const app = createApp();
  let ready = null;

  function ensureConnected() {
    if (!ready) {
      ready = (async () => {
        checkEnv();
        await connect(env.databaseUrl, { max: poolSize });
      })().catch((err) => {
        ready = null;
        throw err;
      });
    }
    return ready;
  }

  return async function handler(req, res) {
    try {
      await ensureConnected();
    } catch (err) {
      console.error('Failed to connect to the database:', err.message);
      res.statusCode = 503;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE', message: 'The server is starting up or cannot reach the database. Try again in a moment.' } }));
      return;
    }
    return app(req, res);
  };
}

export default createServerlessHandler();

// Vercel Function entry point: every /api/* request is rewritten here (see /vercel.json).
// The Express app lives in server/; locally it still runs with `cd server && npm start`.
export { default } from '../server/src/serverless.js';

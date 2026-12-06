import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { prisma } from '../config/db.js';
import { isUuid } from '../controllers/util.js';
import { scopeFor } from '../rules/permissions.js';
import { getMatrix } from '../services/permissions.service.js';
import { ApiError } from './errors.js';

export const COOKIE_NAME = 'st_session';

/** `sessionMinutes`: session timeout from Settings (US-009); the cookie lives as long as the token. */
export function cookieOptions(sessionMinutes = 480) {
  return {
    httpOnly: true,
    secure: env.isProd, // HTTPS only in production
    sameSite: env.isProd ? 'none' : 'lax', // client and API are on different domains in production
    path: '/',
    maxAge: sessionMinutes * 60 * 1000,
  };
}

export const signToken = (user, sessionMinutes = 480) => jwt.sign({ sub: String(user.id) }, env.jwtSecret, { expiresIn: sessionMinutes * 60 });

function readToken(req) {
  if (req.cookies?.[COOKIE_NAME]) return req.cookies[COOKIE_NAME];
  const h = req.headers.authorization;
  return h?.startsWith('Bearer ') ? h.slice(7) : null;
}

/**
 * Requires a valid session. The user is re-loaded on every request so that
 * deactivation and role changes take effect immediately.
 */
export async function authenticate(req, res, next) {
  const token = readToken(req);
  if (!token) throw ApiError.unauthorized();
  let payload;
  try {
    payload = jwt.verify(token, env.jwtSecret);
  } catch {
    throw ApiError.unauthorized('Session expired or invalid. Please sign in again.');
  }
  // Tokens issued by the old MongoDB version carry an ObjectId, not a UUID: treat them as expired.
  const user = isUuid(payload.sub) ? await prisma.user.findUnique({ where: { id: payload.sub } }) : null;
  if (!user || user.status !== 'ACTIVE') throw ApiError.unauthorized('Session expired or invalid. Please sign in again.');
  req.user = { id: user.id, roles: user.roles, fullName: user.fullName, email: user.email, phone: user.phone };
  next();
}

/**
 * Role-based access check against the effective permission matrix (defaults + administrator changes).
 * Sets req.scope to 'all' or 'own' for the controller to apply record ownership.
 */
export const authorize = (action) => async (req, res, next) => {
  const scope = scopeFor(req.user?.roles, action, await getMatrix());
  if (!scope) throw ApiError.forbidden();
  req.scope = scope;
  next();
};

/** IDs of the producer records linked to the signed-in user (FRM "own" scope). */
export async function ownProducerIds(req) {
  if (!req._ownProducerIds) {
    req._ownProducerIds = (await prisma.producer.findMany({ where: { userId: req.user.id }, select: { id: true } })).map((p) => p.id);
  }
  return req._ownProducerIds;
}

/** Throws 403 when the scope is 'own' and the producer isn't the user's. */
export async function assertOwnProducer(req, producerId) {
  if (req.scope !== 'own') return;
  const own = await ownProducerIds(req);
  if (!own.includes(String(producerId))) throw ApiError.forbidden();
}

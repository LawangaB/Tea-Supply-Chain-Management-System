import bcrypt from 'bcryptjs';
import { prisma } from '../config/db.js';
import { ApiError } from '../middleware/errors.js';
import { COOKIE_NAME, cookieOptions, signToken } from '../middleware/auth.js';
import { allowedActions, menuFor, ROLES } from '../rules/permissions.js';
import { audit } from '../services/audit.js';
import { getMatrix } from '../services/permissions.service.js';
import { getLoginSettings, getPasswordPolicy, passwordRules } from '../services/settings.service.js';

// Lockout (failed attempts, lock minutes) and session timeout are Settings – US-009 (ESPTSCMS-75).
const INVALID = () => new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
// Compared against when the email is unknown, so response time doesn't reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

async function sessionPayload(user) {
  const producer = user.roles.includes('FRM')
    ? await prisma.producer.findFirst({ where: { userId: user.id }, select: { id: true, code: true, fullName: true } })
    : null;
  const matrix = await getMatrix();
  return {
    user: {
      id: user.id,
      fullName: user.fullName,
      email: user.email,
      phone: user.phone ?? null,
      roles: user.roles,
      roleNames: user.roles.map((r) => ROLES[r]),
    },
    permissions: allowedActions(user.roles, matrix),
    menu: menuFor(user.roles, matrix),
    producer: producer && { _id: producer.id, code: producer.code, fullName: producer.fullName },
  };
}

const setUser = (id, data) => prisma.user.update({ where: { id }, data });

export async function login(req, res) {
  const { email, password } = req.body;
  // The only query that reads passwordHash (it is omitted by default).
  const user = await prisma.user.findUnique({ where: { email }, omit: { passwordHash: false } });
  if (!user) {
    await bcrypt.compare(password, DUMMY_HASH);
    await audit({ req, action: 'LOGIN_FAILED', entityType: 'User', newValue: { email }, reason: 'unknown email' });
    throw INVALID();
  }

  const settings = await getLoginSettings();
  const now = new Date();
  if (user.lockedUntil && user.lockedUntil > now) {
    const mins = Math.ceil((user.lockedUntil - now) / 60000);
    await audit({ req, user: user.id, action: 'LOGIN_BLOCKED', entityType: 'User', entityId: user.id, reason: 'locked' });
    throw new ApiError(423, 'ACCOUNT_LOCKED', `Too many failed sign-in attempts. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`);
  }
  let { failedLogins } = user;
  if (user.lockedUntil && user.lockedUntil <= now) failedLogins = 0;

  const ok = await bcrypt.compare(password, user.passwordHash);
  if (!ok) {
    failedLogins += 1;
    let reason = `wrong password (${failedLogins})`;
    let lockedUntil = null;
    if (failedLogins >= settings.maxFailedAttempts) {
      lockedUntil = new Date(now.getTime() + settings.lockMinutes * 60000);
      failedLogins = 0;
      reason = `locked for ${settings.lockMinutes} min`;
    }
    await setUser(user.id, { failedLogins, lockedUntil });
    await audit({ req, user: user.id, action: 'LOGIN_FAILED', entityType: 'User', entityId: user.id, reason });
    throw INVALID();
  }

  if (user.status !== 'ACTIVE') {
    await audit({ req, user: user.id, action: 'LOGIN_BLOCKED', entityType: 'User', entityId: user.id, reason: 'deactivated' });
    throw new ApiError(403, 'ACCOUNT_DEACTIVATED', 'This account has been deactivated. Contact your administrator.');
  }

  await setUser(user.id, { failedLogins: 0, lockedUntil: null, lastLoginAt: now });
  await audit({ req, user: user.id, action: 'LOGIN_SUCCESS', entityType: 'User', entityId: user.id });

  res.cookie(COOKIE_NAME, signToken(user, settings.sessionMinutes), cookieOptions(settings.sessionMinutes));
  res.json(await sessionPayload(user));
}

export async function logout(req, res) {
  const { maxAge, ...opts } = cookieOptions(); // eslint-disable-line no-unused-vars
  res.clearCookie(COOKIE_NAME, opts);
  if (req.user) await audit({ req, action: 'LOGOUT', entityType: 'User', entityId: req.user.id });
  res.status(204).end();
}

export async function me(req, res) {
  res.json(await sessionPayload(req.user));
}

/** GET /auth/password-policy – US-009: the configured policy, so forms can show the rules before submitting. */
export async function passwordPolicy(req, res) {
  const policy = await getPasswordPolicy();
  res.json({ ...policy, rules: passwordRules(policy).map(([, rule]) => rule) });
}

/** PATCH /auth/me – US-006: the signed-in user changes their own name / phone (never email or roles). */
export async function updateMe(req, res) {
  const before = await prisma.user.findUnique({ where: { id: req.user.id } });
  const data = Object.fromEntries(Object.entries(req.body).filter(([, v]) => v !== undefined));
  const changed = Object.keys(data).filter((k) => (before[k] ?? null) !== (data[k] ?? null));
  const updated = await prisma.$transaction(async (tx) => {
    const u = await tx.user.update({ where: { id: req.user.id }, data });
    if (changed.length) {
      await audit({
        req, tx, action: 'PROFILE_UPDATED', entityType: 'User', entityId: u.id,
        oldValue: Object.fromEntries(changed.map((k) => [k, before[k] ?? null])),
        newValue: Object.fromEntries(changed.map((k) => [k, u[k] ?? null])),
      });
    }
    return u;
  });
  res.json(await sessionPayload(updated));
}

/**
 * POST /auth/password – US-006: change own password. Needs the current password; the new one must meet the
 * policy (zod) and differ from the current one. Audited as a SECURITY event (the password is never logged).
 */
export async function changePassword(req, res) {
  const { currentPassword, newPassword } = req.body;
  const user = await prisma.user.findUnique({ where: { id: req.user.id }, omit: { passwordHash: false } });
  if (!(await bcrypt.compare(currentPassword, user.passwordHash))) {
    await audit({ req, action: 'PASSWORD_CHANGE_FAILED', entityType: 'User', entityId: user.id, reason: 'wrong current password', category: 'SECURITY' });
    throw ApiError.badRequest('Validation failed', [{ field: 'currentPassword', message: 'Current password is incorrect' }]);
  }
  if (await bcrypt.compare(newPassword, user.passwordHash)) {
    throw ApiError.badRequest('Validation failed', [{ field: 'newPassword', message: 'New password must be different from the current password' }]);
  }
  const passwordHash = await bcrypt.hash(newPassword, 10);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: { passwordHash, passwordChangedAt: new Date(), mustChangePassword: false },
    });
    await audit({ req, tx, action: 'PASSWORD_CHANGED', entityType: 'User', entityId: user.id, category: 'SECURITY' });
  });
  res.status(204).end();
}

import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { SessionClaims, User } from './types.js';

const secret = () => {
  const configured = process.env.SESSION_SECRET;
  if (process.env.NODE_ENV === 'production' && (!configured || configured.length < 32)) {
    throw new Error('session_secret_not_configured');
  }
  if (configured) return configured;
  return 'development-only-change-me';
};
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const decode = <T>(value: string) => JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as T;
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

export const verifyPassword = (password: string, expected: string): boolean => {
  const [algorithm, saltHex, keyHex] = expected.split('$');
  if (algorithm === 'scrypt' && saltHex && keyHex && /^[\da-f]+$/i.test(saltHex) && /^[\da-f]+$/i.test(keyHex)) {
    const salt = Buffer.from(saltHex, 'hex');
    const target = Buffer.from(keyHex, 'hex');
    const actual = scryptSync(password, salt, target.length);
    return actual.length === target.length && timingSafeEqual(actual, target);
  }
  if (/^[\da-f]{64}$/i.test(expected)) {
    const actual = createHash('sha256').update(password).digest();
    const target = Buffer.from(expected, 'hex');
    return timingSafeEqual(actual, target);
  }
  return false;
};

export function signSession(user: User, ttlSeconds = 60 * 60 * 24): string {
  const claims: SessionClaims = { sub: user.id, name: user.name, role: user.role, exp: Math.floor(Date.now() / 1000) + ttlSeconds };
  const body = encode(claims);
  const signature = createHmac('sha256', secret()).update(body).digest('base64url');
  return `${body}.${signature}`;
}

export function verifySession(token: string): SessionClaims {
  const [body, signature] = token.split('.');
  if (!body || !signature) throw new Error('invalid_session');
  const expected = createHmac('sha256', secret()).update(body).digest('base64url');
  if (signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) throw new Error('invalid_session');
  let claims: SessionClaims;
  try { claims = decode<SessionClaims>(body); } catch { throw new Error('invalid_session'); }
  if (!claims.exp || claims.exp < Math.floor(Date.now() / 1000)) throw new Error('expired_session');
  return claims;
}

export function bearerToken(header: string | undefined): string | null {
  const match = header?.match(/^Bearer\s+(.+)$/i);
  return match?.[1] ?? null;
}

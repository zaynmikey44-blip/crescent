import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { getOwnerEmail, timingSafeEqualStrings } from '../../server/store.ts';
import { adminAuth } from '../lib/firebase-admin.ts';

const RUNTIME_OWNER_SESSION_SECRET = crypto.randomBytes(32).toString('hex');

function getOwnerSessionSecret(): string {
  return (
    process.env.ADMIN_SESSION_SECRET ||
    process.env.CHECKOUT_SIGNING_SECRET ||
    RUNTIME_OWNER_SESSION_SECRET
  );
}

export interface AuthRequest extends Request {
  user?: DecodedIdToken & { role: 'customer' };
  owner?: { id: 'owner'; role: 'owner'; email: string };
}

export function signOwnerSessionToken(email: string): string {
  const normalizedEmail = email.trim().toLowerCase();
  const payload = {
    role: 'owner' as const,
    email: normalizedEmail,
    iat: Date.now(),
    exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
    nonce: crypto.randomBytes(8).toString('hex'),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getOwnerSessionSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyOwnerSessionToken(token: string): { valid: boolean; email?: string } {
  if (!token || token.length > 1024) return { valid: false };
  const parts = token.split('.');
  if (parts.length !== 2) return { valid: false };
  const [encoded, sig] = parts;
  if (!encoded || !sig) return { valid: false };

  const expectedSig = crypto
    .createHmac('sha256', getOwnerSessionSecret())
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length) return { valid: false };
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return { valid: false };

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      role?: string;
      email?: string;
      exp?: number;
    };
    if (parsed.role !== 'owner') return { valid: false };
    if (typeof parsed.exp !== 'number' || parsed.exp <= Date.now()) return { valid: false };
    const tokenEmail = typeof parsed.email === 'string' ? parsed.email.trim().toLowerCase() : '';
    if (!tokenEmail) return { valid: false };
    return { valid: true, email: tokenEmail };
  } catch {
    return { valid: false };
  }
}

export async function attachOptionalAuth(req: AuthRequest, _res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    next();
    return;
  }
  const token = authHeader.slice(7).trim();
  if (!token || token.length > 4096) {
    next();
    return;
  }
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    req.user = {
      ...decoded,
      role: 'customer',
    };
  } catch {
    // ignore invalid optional token
  }
  next();
}

export async function requireAuth(req: AuthRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized: Missing authentication token.' });
    return;
  }
  const token = authHeader.slice(7).trim();
  if (!token || token.length > 4096) {
    res.status(401).json({ error: 'Unauthorized: Invalid authentication token.' });
    return;
  }
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    req.user = {
      ...decoded,
      role: 'customer',
    };
    next();
  } catch (error) {
    console.error('Error verifying Firebase ID token:', error);
    res.status(401).json({ error: 'Unauthorized: Invalid or expired session token.' });
  }
}

export async function verifyOwnerSessionFromToken(
  token: string
): Promise<{ valid: boolean; email?: string; reason?: string }> {
  if (!token || token.length > 1024) {
    return { valid: false, reason: 'Invalid or expired owner session.' };
  }
  const verified = verifyOwnerSessionToken(token);
  if (!verified.valid || !verified.email) {
    return { valid: false, reason: 'Invalid or expired owner session.' };
  }
  const activeOwnerEmail = await getOwnerEmail();
  if (!activeOwnerEmail || !timingSafeEqualStrings(verified.email, activeOwnerEmail)) {
    return { valid: false, reason: 'Administrator email authorization has changed.' };
  }
  return { valid: true, email: activeOwnerEmail };
}

export async function requireOwner(req: AuthRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized: Owner sign-in required.' });
    return;
  }
  const token = authHeader.slice(7).trim();
  try {
    const check = await verifyOwnerSessionFromToken(token);
    if (!check.valid || !check.email) {
      res.status(401).json({ error: `Unauthorized: ${check.reason || 'Invalid or expired owner session.'}` });
      return;
    }
    req.owner = { id: 'owner', role: 'owner', email: check.email };
    next();
  } catch (error) {
    console.error('Owner session verification failed:', error);
    res.status(500).json({ error: 'Unable to verify owner authorization.' });
  }
}

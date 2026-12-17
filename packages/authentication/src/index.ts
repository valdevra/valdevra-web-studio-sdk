import { createId, createTimestamp, deepClone } from '@valdevra/utilities';
import { ValidationError, ValdevraError } from '@valdevra/core';
import type { SecurityPrincipal } from '@valdevra/security';

export interface AuthSubject {
  readonly id: string;
  readonly email?: string;
  readonly displayName: string;
  readonly kind: SecurityPrincipal['kind'];
  readonly roles: readonly string[];
  readonly projectScopes?: readonly string[];
  readonly explicitPermissions?: readonly string[];
}

export interface AuthSession {
  readonly sessionId: string;
  readonly token: string;
  readonly subject: AuthSubject;
  readonly providerId: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly revoked: boolean;
}

export interface AuthCredentials {
  readonly identifier: string;
  readonly secret: string;
}

export interface AuthProvider {
  readonly id: string;
  readonly kind: 'credentials' | 'token' | 'external';
  authenticate(credentials: AuthCredentials): Promise<AuthSubject>;
  verifyToken?(token: string): Promise<AuthSubject | undefined>;
}

export class AuthenticationError extends ValdevraError {
  constructor(message: string, code = 'AUTHENTICATION_FAILED', metadata?: Readonly<Record<string, unknown>>) {
    super(message, {
      code,
      category: 'security',
      severity: 'high',
      retryable: false,
      ...(metadata !== undefined ? { metadata } : {}),
    });
  }
}

export interface SessionManagerOptions {
  readonly defaultTtlMs?: number;
  readonly maxSessionsPerSubject?: number;
  readonly maxRetainedRevoked?: number;
}

const textEncoder = new TextEncoder();

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array | undefined {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return undefined;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function generateSecureToken(byteLength = 32): string {
  const globalCrypto = globalThis.crypto;
  if (!globalCrypto || typeof globalCrypto.getRandomValues !== 'function') {
    throw new AuthenticationError(
      'Cryptographic random number generator is unavailable in this runtime.',
      'CSPRNG_UNAVAILABLE',
    );
  }
  const bytes = new Uint8Array(byteLength);
  globalCrypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

/**
 * Portable constant-time string equality check using UTF-8 byte XOR comparison.
 */
export function timingSafeEqual(a: string, b: string): boolean {
  const bufA = textEncoder.encode(a);
  const bufB = textEncoder.encode(b);
  const maxLen = Math.max(bufA.length, bufB.length);
  let diff = bufA.length ^ bufB.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (bufA[i] ?? 0) ^ (bufB[i] ?? 0);
  }
  return diff === 0;
}

function toPrincipal(subject: AuthSubject): SecurityPrincipal {
  return Object.freeze({
    id: subject.id,
    kind: subject.kind,
    roles: Object.freeze([...subject.roles]),
    ...(subject.projectScopes ? { projectScopes: Object.freeze([...subject.projectScopes]) } : {}),
    ...(subject.explicitPermissions
      ? { explicitPermissions: Object.freeze([...subject.explicitPermissions]) }
      : {}),
  });
}

/**
 * Single-process SessionManager issuing, refreshing, verifying, and revoking
 * sessions while mapping verified sessions to SecurityPrincipal objects.
 * Persistent cross-process sessions require plugging an external token store or IdP.
 */
export class SessionManager {
  private readonly providers = new Map<string, AuthProvider>();
  private readonly sessionsById = new Map<string, AuthSession>();
  private readonly sessionIdByToken = new Map<string, string>();
  private readonly revokedOrder: string[] = [];
  private readonly defaultTtlMs: number;
  private readonly maxSessionsPerSubject: number;
  private readonly maxRetainedRevoked: number;

  constructor(options: SessionManagerOptions = {}) {
    this.defaultTtlMs = options.defaultTtlMs ?? 60 * 60 * 1000;
    this.maxSessionsPerSubject = Math.max(1, options.maxSessionsPerSubject ?? 10);
    this.maxRetainedRevoked = Math.max(1, options.maxRetainedRevoked ?? 1000);
  }

  public registerProvider(provider: AuthProvider): void {
    this.providers.set(provider.id, provider);
  }

  public listProviders(): readonly string[] {
    return [...this.providers.keys()];
  }

  public async signInWithCredentials(
    providerId: string,
    credentials: AuthCredentials,
    ttlMs = this.defaultTtlMs,
  ): Promise<AuthSession> {
    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new AuthenticationError(`Auth provider "${providerId}" is not registered.`, 'AUTH_PROVIDER_MISSING');
    }
    const subject = await provider.authenticate(credentials);
    return this.createSession(subject, provider.id, ttlMs);
  }

  public createSession(
    subject: AuthSubject,
    providerId = 'direct',
    ttlMs = this.defaultTtlMs,
    nowMs = Date.now(),
  ): AuthSession {
    if (!subject.id.trim()) {
      throw new ValidationError('AuthSubject id must be non-empty.', { code: 'INVALID_AUTH_SUBJECT' });
    }
    if (ttlMs <= 0) {
      throw new ValidationError('Session TTL must be positive.', { code: 'INVALID_SESSION_TTL' });
    }

    this.pruneExpiredIfNeeded(nowMs);

    // Evict oldest active session if per-subject cap exceeded
    const activeForSubject = [...this.sessionsById.values()]
      .filter((s) => s.subject.id === subject.id && !s.revoked && Date.parse(s.expiresAt) > nowMs)
      .sort((a, b) => a.issuedAt.localeCompare(b.issuedAt));
    while (activeForSubject.length >= this.maxSessionsPerSubject) {
      const oldest = activeForSubject.shift();
      if (oldest) {
        this.revokeSession(oldest.sessionId);
      }
    }

    const session: AuthSession = {
      sessionId: createId('sess'),
      token: generateSecureToken(32),
      subject: deepClone(subject),
      providerId,
      issuedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + ttlMs).toISOString(),
      revoked: false,
    };

    this.sessionsById.set(session.sessionId, session);
    this.sessionIdByToken.set(session.token, session.sessionId);
    return deepClone(session);
  }

  public verifySessionToken(token: string, nowMs = Date.now()): AuthSession {
    if (!token.trim()) {
      throw new AuthenticationError('Authentication token is required.', 'MISSING_AUTH_TOKEN');
    }
    const sessionId = this.sessionIdByToken.get(token);
    if (!sessionId) {
      throw new AuthenticationError('Invalid or unrecognized session token.', 'INVALID_AUTH_TOKEN');
    }
    const session = this.sessionsById.get(sessionId);
    if (!session) {
      throw new AuthenticationError('Session record no longer exists.', 'INVALID_AUTH_TOKEN');
    }
    if (session.revoked) {
      throw new AuthenticationError('Session has been revoked.', 'SESSION_REVOKED');
    }
    if (Date.parse(session.expiresAt) <= nowMs) {
      throw new AuthenticationError('Session token has expired.', 'SESSION_EXPIRED');
    }
    return deepClone(session);
  }

  public resolvePrincipal(token: string, nowMs = Date.now()): SecurityPrincipal {
    const session = this.verifySessionToken(token, nowMs);
    return toPrincipal(session.subject);
  }

  public toPrincipal(subject: AuthSubject): SecurityPrincipal {
    return toPrincipal(subject);
  }

  public refreshSession(token: string, ttlMs = this.defaultTtlMs, nowMs = Date.now()): AuthSession {
    const current = this.verifySessionToken(token, nowMs);
    this.revokeSession(current.sessionId);
    return this.createSession(current.subject, current.providerId, ttlMs, nowMs);
  }

  public revokeSession(sessionId: string): boolean {
    const existing = this.sessionsById.get(sessionId);
    if (!existing) return false;
    if (!existing.revoked) {
      this.sessionsById.set(sessionId, { ...existing, revoked: true });
      this.revokedOrder.push(sessionId);
      while (this.revokedOrder.length > this.maxRetainedRevoked) {
        const evictedId = this.revokedOrder.shift();
        if (evictedId) {
          const evicted = this.sessionsById.get(evictedId);
          this.sessionsById.delete(evictedId);
          if (evicted) {
            this.sessionIdByToken.delete(evicted.token);
          }
        }
      }
    }
    return true;
  }

  public listActiveSessions(subjectId?: string, nowMs = Date.now()): readonly AuthSession[] {
    return [...this.sessionsById.values()]
      .filter(
        (s) =>
          !s.revoked &&
          Date.parse(s.expiresAt) > nowMs &&
          (!subjectId || s.subject.id === subjectId),
      )
      .map((s) => deepClone(s));
  }

  private pruneExpiredIfNeeded(nowMs: number): void {
    const softCap = Math.max(2000, this.maxRetainedRevoked * 2);
    if (this.sessionsById.size < softCap) return;
    for (const [id, session] of this.sessionsById.entries()) {
      if (!session.revoked && Date.parse(session.expiresAt) <= nowMs) {
        this.sessionsById.delete(id);
        this.sessionIdByToken.delete(session.token);
      }
    }
  }
}

export interface CredentialAccountInput {
  readonly subject: AuthSubject;
  readonly identifier: string;
  readonly secretHash: string;
}

/**
 * Non-cryptographic synchronous FNV-1a digest strictly for offline contract testing.
 * Do NOT use for production passwords — use `hashSecretAsync` (PBKDF2-SHA256) or an external IdP.
 */
export function defaultHashSecret(secret: string): string {
  let h1 = 2166136261;
  let h2 = 3735928559;
  for (let i = 0; i < secret.length; i++) {
    const c = secret.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 ^ (c + i), 2246822519);
  }
  return `v1:${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Derives a salted PBKDF2-SHA256 digest using Web Crypto (`crypto.subtle`).
 */
export async function hashSecretAsync(secret: string, iterations = 100_000): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof globalThis.crypto?.getRandomValues !== 'function') {
    throw new AuthenticationError('Web Crypto API is unavailable in this runtime.', 'CRYPTO_UNAVAILABLE');
  }
  const safeIterations = Math.max(10_000, Math.floor(iterations));
  const salt = new Uint8Array(16);
  globalThis.crypto.getRandomValues(salt);
  const keyMaterial = await subtle.importKey('raw', textEncoder.encode(secret), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: safeIterations, hash: 'SHA-256' },
    keyMaterial,
    256,
  );
  return `pbkdf2_sha256$${safeIterations}$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(bits))}`;
}

/**
 * Verifies a plaintext secret against a digest produced by `hashSecretAsync`.
 */
export async function verifySecretAsync(secret: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') {
    return false;
  }
  const iterations = Number(parts[1]);
  const salt = hexToBytes(parts[2] ?? '');
  const expectedHex = parts[3] ?? '';
  if (!Number.isInteger(iterations) || iterations < 10_000 || !salt || !expectedHex) {
    return false;
  }
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    return false;
  }
  const keyMaterial = await subtle.importKey('raw', textEncoder.encode(secret), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await subtle.deriveBits(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
    keyMaterial,
    256,
  );
  return timingSafeEqual(bytesToHex(new Uint8Array(bits)), expectedHex);
}

interface StoredCredentialAccount {
  readonly subject: AuthSubject;
  readonly secretHash: string;
  readonly mode: 'sync' | 'pbkdf2';
}

export class InMemoryCredentialAuthProvider implements AuthProvider {
  public readonly id = 'in-memory-credentials';
  public readonly kind = 'credentials' as const;
  private readonly accounts = new Map<string, StoredCredentialAccount>();
  private readonly hashFn: (secret: string) => string;
  private readonly dummyHash: string;

  constructor(hashFn: (secret: string) => string = defaultHashSecret) {
    this.hashFn = hashFn;
    this.dummyHash = hashFn('__valdevra_missing_account_sentinel__');
  }

  public registerAccount(identifier: string, secret: string, subject: AuthSubject): void {
    const key = identifier.trim().toLowerCase();
    if (!key || !secret) {
      throw new ValidationError('Account identifier and secret must be non-empty.', {
        code: 'INVALID_ACCOUNT_INPUT',
      });
    }
    this.accounts.set(key, {
      subject: deepClone(subject),
      secretHash: this.hashFn(secret),
      mode: 'sync',
    });
  }

  public async registerAccountAsync(
    identifier: string,
    secret: string,
    subject: AuthSubject,
    iterations?: number,
  ): Promise<void> {
    const key = identifier.trim().toLowerCase();
    if (!key || !secret) {
      throw new ValidationError('Account identifier and secret must be non-empty.', {
        code: 'INVALID_ACCOUNT_INPUT',
      });
    }
    const secretHash = await hashSecretAsync(secret, iterations);
    this.accounts.set(key, {
      subject: deepClone(subject),
      secretHash,
      mode: 'pbkdf2',
    });
  }

  public async authenticate(credentials: AuthCredentials): Promise<AuthSubject> {
    const key = credentials.identifier.trim().toLowerCase();
    const record = this.accounts.get(key);
    const provided = typeof credentials.secret === 'string' ? credentials.secret : '';
    if (!record) {
      timingSafeEqual(this.hashFn(provided), this.dummyHash);
      throw new AuthenticationError('Invalid identifier or secret.', 'INVALID_CREDENTIALS');
    }
    const valid =
      record.mode === 'pbkdf2'
        ? await verifySecretAsync(provided, record.secretHash)
        : timingSafeEqual(this.hashFn(provided), record.secretHash);
    if (!valid) {
      throw new AuthenticationError('Invalid identifier or secret.', 'INVALID_CREDENTIALS');
    }
    return deepClone(record.subject);
  }
}

export function createAuthenticationTimestamp(): string {
  return createTimestamp();
}

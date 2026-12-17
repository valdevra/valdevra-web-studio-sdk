import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AuthenticationError,
  InMemoryCredentialAuthProvider,
  SessionManager,
} from '../src/index.ts';

test('SessionManager authenticates credentials, rotates tokens, and revokes sessions', async () => {
  const provider = new InMemoryCredentialAuthProvider();
  provider.registerAccount('alice@valdevra.dev', 'correct-horse-battery', {
    id: 'usr_alice',
    displayName: 'Alice',
    kind: 'user',
    roles: ['developer'],
    projectScopes: ['prj_1'],
  });

  const sessions = new SessionManager({ defaultTtlMs: 60_000 });
  sessions.registerProvider(provider);

  await assert.rejects(
    () => sessions.signInWithCredentials('in-memory-credentials', { identifier: 'alice@valdevra.dev', secret: 'wrong' }),
    (err: unknown) => err instanceof AuthenticationError && err.code === 'INVALID_CREDENTIALS',
  );

  const session = await sessions.signInWithCredentials('in-memory-credentials', {
    identifier: 'alice@valdevra.dev',
    secret: 'correct-horse-battery',
  });

  const principal = sessions.resolvePrincipal(session.token);
  assert.equal(principal.id, 'usr_alice');
  assert.deepEqual(principal.projectScopes, ['prj_1']);

  const refreshed = sessions.refreshSession(session.token);
  assert.notEqual(refreshed.token, session.token);
  assert.throws(
    () => sessions.verifySessionToken(session.token),
    (err: unknown) => err instanceof AuthenticationError && err.code === 'SESSION_REVOKED',
  );

  assert.equal(sessions.revokeSession(refreshed.sessionId), true);
  assert.equal(sessions.listActiveSessions('usr_alice').length, 0);
});

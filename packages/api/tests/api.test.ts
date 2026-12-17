import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthorizationEngine } from '@valdevra/security';
import { SessionManager } from '@valdevra/authentication';
import { ApiRouter } from '../src/index.ts';

test('ApiRouter enforces authentication, RBAC permission, validation, and rate limits', async () => {
  const authorization = new AuthorizationEngine();
  const sessions = new SessionManager();
  const router = new ApiRouter({ authorization, sessions });

  router.register<{ name: string }, { ok: boolean; projectId: string; name: string }>({
    id: 'update-project',
    method: 'PATCH',
    path: '/projects/:projectId',
    permission: { scope: 'project', action: 'update', projectIdParam: 'projectId' },
    rateLimit: { maxRequests: 2, windowMs: 60_000 },
    validateBody: (raw) => {
      const obj = raw as { name?: unknown };
      if (!obj || typeof obj.name !== 'string' || !obj.name.trim()) {
        throw new Error('Field "name" must be a non-empty string.');
      }
      return { name: obj.name.trim() };
    },
    handler: (req) => ({
      ok: true,
      projectId: req.params['projectId'] ?? '',
      name: req.body.name,
    }),
  });

  // 1. Unauthenticated request rejected with 401
  const unauth = await router.dispatch({
    method: 'PATCH',
    path: '/projects/p1',
    body: { name: 'Alpha' },
  });
  assert.equal(unauth.status, 401);

  // 2. Viewer lacks project:update -> 403
  const viewerSession = sessions.createSession({
    id: 'usr_viewer',
    displayName: 'Viewer',
    kind: 'user',
    roles: ['viewer'],
  });
  const forbidden = await router.dispatch({
    method: 'PATCH',
    path: '/projects/p1',
    headers: { Authorization: `Bearer ${viewerSession.token}` },
    body: { name: 'Alpha' },
  });
  assert.equal(forbidden.status, 403);

  // 3. Developer scoped to p1 succeeds -> 200
  const devSession = sessions.createSession({
    id: 'usr_dev',
    displayName: 'Dev',
    kind: 'user',
    roles: ['developer'],
    projectScopes: ['p1'],
  });
  const ok1 = await router.dispatch({
    method: 'PATCH',
    path: '/projects/p1',
    headers: { Authorization: `Bearer ${devSession.token}` },
    body: { name: 'Alpha' },
  });
  assert.equal(ok1.status, 200);
  assert.deepEqual(ok1.body, { ok: true, projectId: 'p1', name: 'Alpha' });

  // 4. Cross-project access denied -> 403 (or rate limited if same bucket; different scope hits rate limit first if exceeded)
  const crossProj = await router.dispatch({
    method: 'PATCH',
    path: '/projects/p2',
    headers: { Authorization: `Bearer ${devSession.token}` },
    body: { name: 'Beta' },
  });
  assert.equal(crossProj.status, 403);

  // 5. Third request within rate limit window -> 429
  const limited = await router.dispatch({
    method: 'PATCH',
    path: '/projects/p1',
    headers: { Authorization: `Bearer ${devSession.token}` },
    body: { name: 'Gamma' },
  });
  assert.equal(limited.status, 429);
});

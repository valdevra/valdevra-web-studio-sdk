import { createStudioWorkspace } from '@valdevra/valdevra-web-studio-sdk';

async function main() {
  const ws = createStudioWorkspace({ name: 'Example Core & API Studio', logLevel: 'info' });
  await ws.start();

  // Register a user account and issue a bearer token session
  const devSession = ws.sessions.createSession({
    id: 'usr_demo',
    displayName: 'Demo Developer',
    kind: 'user',
    roles: ['developer'],
    projectScopes: ['prj_demo'],
  });

  ws.api.register({
    id: 'project-status',
    method: 'GET',
    path: '/projects/:projectId/status',
    permission: { scope: 'project', action: 'read', projectIdParam: 'projectId' },
    handler: (req) => ({
      projectId: req.params['projectId'],
      actor: req.principal?.id,
      studioState: ws.studio.state,
    }),
  });

  const res = await ws.api.dispatch({
    method: 'GET',
    path: '/projects/prj_demo/status',
    headers: { Authorization: `Bearer ${devSession.token}` },
  });

  console.log('Example 01 (Core, Sessions & API Dispatch):', res.status, res.body);
  console.log('Authorization audit trail size:', ws.authorization.getAuditLog().length);

  await ws.dispose();
}

await main();

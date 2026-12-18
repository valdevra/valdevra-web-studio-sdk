import { createStudioWorkspace } from '@valdevra/valdevra-web-studio-sdk';

async function main() {
  const ws = createStudioWorkspace({ name: 'Example Blueprints & Execution', logLevel: 'warn' });
  await ws.start();

  const { project, blueprintReport } = await ws.createProject({
    name: 'Checkout API',
    blueprintId: 'api-service',
  });

  const build = await ws.build.buildProject(ws.projects, project.id, { useCache: true });
  const verify = await ws.artifacts.verify(build.artifact!.id);

  ws.deployments.registerTarget({
    id: 'prod-eu',
    name: 'EU Production',
    environment: 'production',
    provider: 'managed-cloud',
  });

  const deploy = await ws.deployments.deploy({
    projectId: project.id,
    targetId: 'prod-eu',
    artifactId: build.artifact!.id,
    principal: ws.systemPrincipal,
  });
  const health = ws.deployments.checkHealth(deploy.id);
  const rolledBack = await ws.deployments.rollback({
    deploymentId: deploy.id,
    principal: ws.systemPrincipal,
    reason: 'Example clean rollback demonstration',
  });

  console.log('Example 02 (Blueprints, Build, Verify, Deploy & Rollback):', {
    project: project.name,
    capabilities: blueprintReport?.enabledCapabilities,
    checksum: build.artifact?.checksum,
    artifactVerified: verify.valid,
    initialHealth: health.healthy,
    finalStatus: rolledBack.status,
  });

  await ws.dispose();
}

await main();

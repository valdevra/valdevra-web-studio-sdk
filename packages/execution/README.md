# `@valdevra/execution`

- **Domain:** Execution, Build & Deployment
- **Category:** Runtime, Sandbox, Build Caching, Environments, Artifacts & Deployment
- **Status:** Implemented
- **Dependencies:** `@valdevra/types`, `@valdevra/utilities`, `@valdevra/core`, `@valdevra/security`, `@valdevra/infrastructure`, `@valdevra/projects`

## Purpose
Provides registered `RuntimeManager` command execution, `SandboxManager` resource-bounded execution, `EnvironmentManager` variable validation and secret redaction, checksummed `ArtifactRegistry` verification/pruning, content-hashed `BuildEngine` caching, and `DeploymentEngine` with RBAC-gated production deploy and rollback.

## Security Boundaries & Limitations
- Never uses `eval()` or unsanitized shell invocation.
- `SandboxManager` discloses `contract.osLevelIsolation = false` for in-process execution; OS/container isolation requires a container runtime adapter.
- Production and staging `deploy()` and `rollback()` operations strictly require `deployment:deploy`.

## Example
```ts
import { createStudioWorkspace } from '@valdevra/valdevra-web-studio-sdk';

const ws = createStudioWorkspace({ name: 'Demo Studio' });
await ws.start();
const { project } = await ws.createProject({ name: 'Demo API', blueprintId: 'api-service' });
ws.deployments.registerTarget({
  id: 'prod',
  name: 'Production',
  environment: 'production',
  provider: 'managed-cloud',
});

const build = await ws.build.buildProject(ws.projects, project.id, { useCache: true });
const deploy = await ws.deployments.deploy({
  projectId: project.id,
  targetId: 'prod',
  artifactId: build.artifact!.id,
  principal: ws.systemPrincipal,
});
await ws.deployments.rollback({ deploymentId: deploy.id, principal: ws.systemPrincipal });
await ws.dispose();
```

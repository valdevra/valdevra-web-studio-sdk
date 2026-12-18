# VWS Documentation — Developer, Testing & Release Guide

## 1. Quickstart & Subpath Exports

Import the unified **VWS SDK** facade or pull only the domain module required for tree-shaking:

```ts
import { createStudioWorkspace } from '@valdevra/valdevra-web-studio-sdk';

// Selective tree-shakeable subpaths (23 export entries total including '.')
import { ServiceRegistry, createServiceToken } from '@valdevra/valdevra-web-studio-sdk/core';
import { AuthorizationEngine } from '@valdevra/valdevra-web-studio-sdk/security';
import { SessionManager } from '@valdevra/valdevra-web-studio-sdk/authentication';
import { ApiRouter } from '@valdevra/valdevra-web-studio-sdk/api';
import { ProjectManager, CapabilityRegistry } from '@valdevra/valdevra-web-studio-sdk/projects';
import { PluginHost } from '@valdevra/valdevra-web-studio-sdk/plugins';
import { ExtensionRegistry } from '@valdevra/valdevra-web-studio-sdk/extensions';
import { AgentRegistry, AgentSessionManager } from '@valdevra/valdevra-web-studio-sdk/agents';
import { AgentRuntime, PlanningEngine } from '@valdevra/valdevra-web-studio-sdk/orchestration';
import { AgentEvaluator, AgentRecorder } from '@valdevra/valdevra-web-studio-sdk/evaluation';
import { AutonomousAppGenerator } from '@valdevra/valdevra-web-studio-sdk/autonomous-generator';
```

See runnable end-to-end scripts in [`examples/`](../examples/) (run `npm run build:packages` first before invoking `npx tsx examples/<file>.ts`, as each example imports `@valdevra/valdevra-web-studio-sdk`):
- `examples/01-core-auth-api.ts` — Core DI, `SessionManager`, RBAC `AuthorizationEngine`, and `ApiRouter`
- `examples/02-projects-build-deploy.ts` — Blueprints, `BuildEngine`, `ArtifactRegistry`, and RBAC `DeploymentEngine` + rollback
- `examples/03-ai-workflows.ts` — `AiRegistry` streaming, `ToolBroker`, and `DatabaseCheckpointStore` workflow resume
- `examples/04-agents-and-generator.ts` — `AgentRuntime`, approval pause/resume, `ModelRouter`, `AgentEvaluator`, and `AutonomousAppGenerator` supervised run

---

## 2. Testing Architecture

| Test Layer | Command / Location | Coverage |
| :--- | :--- | :--- |
| **Unit & Integration** | `npm run test:sdk` (`packages/*/tests/*.test.ts`) | All 16 packages individually and via cross-package workflows |
| **Contract Tests** | `frameworks.test.ts`, `ai.test.ts`, `infrastructure.test.ts` | Framework adapters, AI streaming/usage, storage/DB adapter contracts |
| **Security & Isolation** | `security.test.ts`, `infrastructure.test.ts`, `api.test.ts`, `projects.test.ts` | RBAC inheritance/deny, traversal prevention, Bearer revocation, sandboxed plugins, deploy gates |
| **Type Contracts** | `tests/type-contracts.test.ts` + `npm run lint` | Compile-time generic inference checks (`ServiceToken<T>`, `ConfigurationEngine<T>`, `EventBus`, `WorkflowEngine<S>`) |
| **Export & DAG Check** | `npm run validate:packages` | Verifies `"sideEffects": false`, compiled `.js`/`.d.ts` for all export maps, ESM runtime import, and 0 cycles |
| **Full E2E** | `tests/full-sdk-e2e.test.ts` | Full workspace initialization through deploy, rollback, AI streaming, and workflow completion |
| **Benchmarks** | `npm run bench` | Startup, DI resolution, auth, sessions, events, filesystem, `heapUsed` delta, and `dist/` sizes |

---

## 3. Versioning, Breaking Change & Deprecation Policy

1. **Semantic Versioning (`MAJOR.MINOR.PATCH`)**: Every package follows SemVer. All 16 packages in the `@valdevra/*` workspace track the same version in lockstep with the root `package.json` (verified by `npm run validate:packages`).
2. **Deprecation Window**: Public symbols slated for removal are annotated with `@deprecated` JSDoc notices plus a documented replacement across at least one minor release before removal in a major version bump.
3. **Migration & Changelog**: Breaking contract adjustments are recorded in [`CHANGELOG.md`](../CHANGELOG.md) with explicit before/after examples.
4. **External Blocker Policy**: Features gated on absent external dependencies (`ValdevraFrameworkAdapter` for `valdevra-js`) stay marked `Blocked` in [`docs/compatibility-matrix.md`](./compatibility-matrix.md) and throw typed `ValdevraFrameworkUnavailableError` until real upstream contracts are verified.

---

## 4. Contribution Checklist

1. Preserve the strict downward package DAG (`types` -> `utilities` -> `core` -> Tier 1 -> Tier 2 -> `valdevra-web-studio-sdk`).
2. Never import optional or external framework packages from core tiers.
3. Add matching unit, security, and type-inference tests before modifying public exports.
4. Run `npm run check` (`build:packages`, `validate:packages`, `test:sdk`, `lint`, `build`).

---

## 5. Releasing & Publishing

Releases are automated via [`.github/workflows/release.yml`](../.github/workflows/release.yml):

1. Bump the lockstep version in the root `package.json`, every `packages/*/package.json`, and `packages/sdk/src/identity.ts`, run `bun install` so workspace versions in `bun.lock` stay synchronized (required by `bun install --frozen-lockfile` in CI), then run `npm run check`.
2. Update [`CHANGELOG.md`](../CHANGELOG.md) (and [`docs/migration-guide.md`](./migration-guide.md) for breaking changes, plus [`SECURITY.md`](../SECURITY.md) supported versions on minor/major bumps).
3. Test packaging with **Actions -> Release -> Run workflow** using the default `dry_run: true` option. This builds all 16 packages, packs tarballs via `bun pm pack`, verifies `LICENSE`, `README.md`, `dist/`, and rewritten `workspace:*` dependency versions, unpacks them into an isolated folder, and executes every script in `examples/` against the packed output.
4. Configure an `NPM_TOKEN` repository secret with publish access to `@valdevra/*`, then push a matching tag (`git tag vX.Y.Z && git push origin vX.Y.Z`). The workflow checks that the tag matches `package.json`, selects an appropriate npm dist-tag automatically for prerelease versions (`alpha`, `beta`, `rc`, `next`, or `latest` for stable releases), and publishes all 16 packages in topological order using `bun publish --access public --tag <tag> --tolerate-republish`.

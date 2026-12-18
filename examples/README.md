# VWS SDK Examples

Runnable TypeScript examples importing directly from `@valdevra/valdevra-web-studio-sdk`. Each script runs end-to-end with in-memory defaults and the built-in deterministic AI contract stub—no external API keys or servers required.

## Examples

- [`01-core-auth-api.ts`](./01-core-auth-api.ts) — Studio workspace lifecycle, session bearer tokens, scoped RBAC authorization, and typed `ApiRouter` dispatch.
- [`02-projects-build-deploy.ts`](./02-projects-build-deploy.ts) — Project creation from a blueprint, cached `BuildEngine` build, checksummed `ArtifactRegistry` verification, and RBAC-gated `DeploymentEngine` deploy + rollback.
- [`03-ai-workflows.ts`](./03-ai-workflows.ts) — `AiRegistry` streaming, approval-gated `ToolBroker` execution, and resumable workflows backed by `DatabaseCheckpointStore`.
- [`04-agents-and-generator.ts`](./04-agents-and-generator.ts) — `ModelRouter` selection, `AgentRuntime` approval pause/resume, sequential multi-agent orchestration, trace replay, `AgentEvaluator`, and a supervised 30-stage `AutonomousAppGenerator` run.

## Running Inside This Repository

Build the workspace packages once, then execute any script with `tsx`:

```bash
npm run build:packages
npx tsx examples/01-core-auth-api.ts
npx tsx examples/02-projects-build-deploy.ts
npx tsx examples/03-ai-workflows.ts
npx tsx examples/04-agents-and-generator.ts
```

## Running in an External Project

Install the published umbrella package (plus `tsx` to run TypeScript directly) and copy any example file:

```bash
npm install @valdevra/valdevra-web-studio-sdk
npm install -D tsx
npx tsx 01-core-auth-api.ts
```

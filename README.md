# Valdevra Web Studio SDK (VWS)

[![CI](https://github.com/valdevra/valdevra-web-studio-sdk/actions/workflows/ci.yml/badge.svg)](https://github.com/valdevra/valdevra-web-studio-sdk/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-334155.svg)](./LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20.0.0-334155.svg)](https://nodejs.org)
[![ESM Only](https://img.shields.io/badge/module-ESM-0284c7.svg)](https://nodejs.org/api/esm.html)

Web-only, framework-independent, ESM-first TypeScript SDK monorepo (`16` scoped packages) powering universal multi-language projects for **Valdevra Web Studio**, **Valdevra Core** integration contracts, and future **Valdevra.js** framework adapters.

## Project Identity

| Field | Value |
| :--- | :--- |
| **Full name** | Valdevra Web Studio SDK |
| **Short name** | VWS |
| **Technical identifier** | `vws` |
| **NPM package** | `@valdevra/valdevra-web-studio-sdk` |
| **Documentation** | VWS Documentation ([`docs/`](./docs/README.md)) |
| **SDK reference** | VWS SDK |

## Installation

```bash
npm install @valdevra/valdevra-web-studio-sdk
```

```bash
pnpm add @valdevra/valdevra-web-studio-sdk
# or
bun add @valdevra/valdevra-web-studio-sdk
```

> **Note:** The unified `@valdevra/valdevra-web-studio-sdk` package ships strict ESM with full `.d.ts` declarations and zero third-party runtime dependencies across all 16 SDK packages.

## Quickstart

```ts
import {
  VWS_IDENTITY,
  createStudioWorkspace,
} from '@valdevra/valdevra-web-studio-sdk';

const workspace = createStudioWorkspace({ name: 'acme-vws' });
await workspace.start();

const { project } = await workspace.createProject({
  name: 'Billing Dashboard',
  blueprintId: 'saas-dashboard',
});

const build = await workspace.build.buildProject(workspace.projects, project.id);
console.log(VWS_IDENTITY.sdkReference, VWS_IDENTITY.version, build.ok);

await workspace.dispose();
```

You can also import tree-shakeable domain subpaths directly (`23` export entries total: `.` plus `22` subpaths):

```ts
import { ServiceRegistry, createServiceToken } from '@valdevra/valdevra-web-studio-sdk/core';
import { AuthorizationEngine } from '@valdevra/valdevra-web-studio-sdk/security';
import { TechnologyDetector } from '@valdevra/valdevra-web-studio-sdk/languages';
import { AgentRuntime } from '@valdevra/valdevra-web-studio-sdk/orchestration';
import { AutonomousAppGenerator } from '@valdevra/valdevra-web-studio-sdk/autonomous-generator';
```

## Package Catalog

| Package | Domain | Phase | Status |
| :--- | :--- | :---: | :--- |
| `@valdevra/types` | Shared Foundations | 1 | Implemented |
| `@valdevra/utilities` | Shared Foundations | 1 | Implemented |
| `@valdevra/core` | Core Platform Services | 1 | Implemented |
| `@valdevra/configuration` | Configuration | 1 | Implemented |
| `@valdevra/security` | Security & RBAC | 3 | Implemented |
| `@valdevra/authentication` | Security & Identity | 3 | Implemented |
| `@valdevra/api` | Developer APIs & Routing | 3 | Implemented |
| `@valdevra/events` | Events & Hooks | 2 | Implemented |
| `@valdevra/infrastructure` | Storage, Safe FS, DB & Migrations | 2–3 | Implemented |
| `@valdevra/projects` | Projects, Capabilities, Modules, Plugins & Extensions | 2–3 | Implemented |
| `@valdevra/frameworks` | Framework Adapters, Universal Language Registry (12), Package Managers (12), Technology Detector & Valdevra.js Contract | 4 | Partial (`valdevra-js` Blocked) |
| `@valdevra/generator` | Template & Composable Blueprint Engine (5 Blueprints) | 4–5 | Implemented |
| `@valdevra/execution` | Runtime, External Execution Providers, Sandbox, Build, Environments, Artifacts & Deployments | 5 | Implemented |
| `@valdevra/ai` | AI Provider Routing, Autonomous Agent Runtime, Planning, Evaluation & Valdevra Core Contracts (10 Exports) | 6, 8–10 | Implemented |
| `@valdevra/workflows` | Workflow Engine (Parallel, Retries, Idempotency, Checkpoints, Resume) | 6 | Implemented |
| `@valdevra/valdevra-web-studio-sdk` | Unified Public SDK Entrypoint, 30-Stage `AutonomousAppGenerator` & 23 Export Entries (`.` + 22 Subpaths) | 7, 11–12 | Implemented |

## VWS Documentation

- [`docs/README.md`](./docs/README.md) — VWS Documentation index
- [`docs/architecture.md`](./docs/architecture.md) — Strict 16-package acyclic DAG, lifecycle FSM, and security boundaries
- [`docs/subsystems.md`](./docs/subsystems.md) — Domain-by-domain contracts and guarantees
- [`docs/agent-system.md`](./docs/agent-system.md) — Autonomous agent runtime, sessions, memory, planning, orchestration, evaluation, and interop contracts
- [`docs/autonomous-generator.md`](./docs/autonomous-generator.md) — 30-stage application generator, modes, quality gates, checkpoints, and honest delivery reporting
- [`docs/compatibility-matrix.md`](./docs/compatibility-matrix.md) — Framework adapters, 12-language matrix, and durability disclosures
- [`docs/developer-guide.md`](./docs/developer-guide.md) — Subpath exports, testing architecture, versioning, and release workflow
- [`docs/migration-guide.md`](./docs/migration-guide.md) — Release upgrade notes (including `@valdevra/studio-sdk` -> `@valdevra/valdevra-web-studio-sdk`)
- [`examples/`](./examples/) — Runnable end-to-end TypeScript scripts

## Honest Runtime Boundaries

- **Web-only SDK runtime**: All 16 packages execute in modern web browsers with zero unintended `node:*` or bare Node builtin imports (verified in CI; the optional host adapter lives exclusively at `@valdevra/infrastructure/node`).
- **In-memory defaults & contracts**: `InMemoryStorageAdapter`, `InMemoryDatabaseAdapter`, `SessionManager`, `InMemoryCheckpointStore`, `AgentSessionManager`, `InMemoryScopedMemoryStore`, `InMemoryAgentArtifactStore`, `ApprovalManager`, `InMemoryToolCredentialProvider`, `InMemoryKnowledgeRetriever`, and `AutonomousAppGenerator` run state are single-process in-memory stores (`isDurableAcrossRestarts: false`). `ContractTestAiProvider` is a deterministic offline contract stub (`isTestStub: true`), `SandboxManager` enforces in-process capability/timeout/output ceilings (`osLevelIsolation: false`), and remote A2A, browser automation, OS code execution, package installation, native tests, and live deployments require explicit external host providers.
- **Valdevra.js status**: `ValdevraFrameworkAdapter` remains explicitly `blocked` (throwing `ValdevraFrameworkUnavailableError`) until the upstream Valdevra.js repository is attached; no framework APIs are fabricated.

## Local Development

Workspace packages use the `workspace:*` protocol. Install dependencies with **Bun** (matching `bun.lock`, tested with Bun `1.4.x`) on **Node.js `^20.19.0 || >= 22.12.0`** (matching Vite 8 for the workbench; published SDK packages support Node.js `>= 20`):

```bash
bun install
npm run check
```

### Workspace Scripts

- `npm run dev` — Launch the interactive VWS SDK Workbench on port 3000
- `npm run check` — Run the full verification pipeline (build packages, validate DAG/exports/metadata, run SDK tests, lint, build workbench)
- `npm run build:packages` — Compile all 16 packages via `tsc -b tsconfig.packages.json` (ESM + `.d.ts`)
- `npm run validate:packages` — Verify publish metadata, `VWS_IDENTITY` parity, workspace version lockstep, `tsconfig.json` references, READMEs, dynamic ESM imports, zero unintended Node builtin imports, and acyclic dependencies
- `npm run test:sdk` — Execute automated `node:test` unit, type-contract, security, regression, and E2E suites
- `npm run bench` — Run VWS SDK performance benchmarks and inspect compiled ESM bundle sizes
- `npm run lint` — Run strict TypeScript typechecking (`tsc --noEmit`)
- `npm run build` — Build the web workbench bundle
- `npm run clean` — Remove `dist/`, `packages/*/dist/`, and `tsconfig.tsbuildinfo` caches

## Contributing, Security & License

- Read [`CONTRIBUTING.md`](./CONTRIBUTING.md) and [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md) before opening a pull request.
- Report security vulnerabilities privately via [`SECURITY.md`](./SECURITY.md).
- See [`CHANGELOG.md`](./CHANGELOG.md) for release history.
- Released under the [MIT License](./LICENSE).

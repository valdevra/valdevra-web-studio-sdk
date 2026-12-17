# Phase 0 — Repository & Technical Discovery Report

**Date:** 2026-12-16  
**Scope:** Valdevra Web Studio SDK (VWS) Foundation (Phase 0 & Phase 1 — historical snapshot)

## 1. Repository Assessment

Inspection of the workspace root revealed a clean starter application with:
- Vite 8.3 (`vite.config.ts`) + React 19 + Tailwind CSS v4 (`@tailwindcss/vite`)
- TypeScript 7.0.2 (`tsc --noEmit`)
- Express 4.21.2, `tsx` 4.21.0, `lucide-react` 0.546.0
- Available runtimes in container: `node`, `npm`, `bun` (`pnpm` binary is not pre-installed in the container PATH, so `pnpm-workspace.yaml` and `.npmrc` are authored alongside standard npm `workspaces` in `package.json`).

### Reusable Existing Functionality
- `package.json` already uses `"type": "module"` (ESM-first).
- `tsx` is installed for fast TypeScript execution and `node:test` test runs.
- `vite.config.ts` provides a clean bundling pipeline for the Studio Workbench UI.

## 2. Valdevra.js Inspection & Blocker Report

- **Status:** `Blocked`
- **Finding:** No Valdevra.js repository, package, or source files exist in this workspace or in `node_modules`.
- **Policy:** Per SDK engineering policy (*never invent APIs*, *never claim untested compatibility*), no synthetic Valdevra.js adapter APIs were fabricated. `@valdevra/valdevra-adapter` remains in **Blocked / Deferred to Phase 4** until the real Valdevra.js source repository is available for inspection.

## 3. Architecture Decision Records (ADRs)

- **ADR-001 (ESM-First Monorepo with Strict Package DAG):** All packages under `packages/*` export strict ESM with `"sideEffects": false` and explicit `"exports"` maps. Dependencies flow strictly downward (`configuration -> core -> utilities -> types`), preventing circular imports.
- **ADR-002 (Zero-Runtime `@valdevra/types`):** Shared contracts contain TypeScript types only so downstream consumers incur zero runtime bundle overhead.
- **ADR-003 (Lightweight DI Without Decorator Magic):** `ServiceRegistry` uses explicit `ServiceToken<T>` objects and factory functions rather than `reflect-metadata` or class decorators, keeping initialization fast, tree-shakeable, and runtime-independent.
- **ADR-004 (Secret-Safe Configuration by Default):** `ConfigurationEngine` stores `SecretReference` markers (`{ $secret }`), freezes snapshots deeply, and automatically redacts resolved or sensitive keys during serialization and logging.

## 4. Risk Register

| Risk | Severity | Mitigation |
| :--- | :---: | :--- |
| Valdevra.js repository unavailable in workspace | High | Isolate framework specifics behind Phase 4 adapter contracts; keep Phase 1–3 core 100% framework-independent. |
| `pnpm` CLI absent in container runtime | Medium | Maintain both `pnpm-workspace.yaml` and standard `package.json` `workspaces` + `tsx --test` scripts. |
| Secret leakage via logs or config serialization | High | Enforce key-pattern and `$secret` redaction in both `StructuredLogger` and `ConfigurationEngine.serializeSafe()`. |
| Path traversal in future filesystem/project tools | High | Provide `resolveSafeRelativePath` and `assertSafePath` in `@valdevra/utilities/path` with explicit root boundary checks. |

## 5. Implementation Roadmap (Phases 0–7)

- **Phase 0:** Repository Discovery & Architecture *(Completed)*
- **Phase 1:** SDK Foundation (`types`, `utilities`, `core`, `configuration`) *(Completed)*
- **Phase 2:** Project Engine, Capabilities, Modules, Plugins, Extensions, Events, Hooks *(Planned)*
- **Phase 3:** Authorization, Permissions, Storage, Filesystem, Database, Migrations *(Planned)*
- **Phase 4:** Framework Adapters, Valdevra.js Adapter (pending repo access), Generator, Blueprints *(Planned / Blocked on Valdevra.js)*
- **Phase 5:** Runtime, Sandbox, Build, Environments, Artifacts, Deployment *(Planned)*
- **Phase 6:** AI Provider Contracts, Valdevra Core Integration, Workflows *(Planned)*
- **Phase 7:** Unified `@valdevra/valdevra-web-studio-sdk` Package (originally `@valdevra/studio-sdk`), Benchmarks, Release Automation *(Completed in later phases)*

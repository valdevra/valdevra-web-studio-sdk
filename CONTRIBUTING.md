# Contributing to Valdevra Web Studio SDK (VWS)

Thank you for contributing to the **Valdevra Web Studio SDK (VWS)** monorepo (`vws`). Please review the [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md) and [`SECURITY.md`](./SECURITY.md), and follow these standards to keep the 16-package workspace strictly typed, acyclic, and honest about runtime guarantees.

## Architecture Principles

1. **Preserve the Acyclic Package DAG**: Dependencies between `packages/*` must remain strictly downward with zero circular edges. Run `npm run validate:packages` after modifying any package's `package.json` or imports.
2. **ESM-First & Tree-Shakeable**: Every workspace package uses `"type": "module"` and `"sideEffects": false`, compiles cleanly with `tsc -b tsconfig.packages.json`, uses explicit `.ts` extensions for relative imports inside `src/`, and emits normalized `.js` specifiers in both `dist/**/*.js` and `dist/**/*.d.ts` (alongside a synced `LICENSE` copy).
3. **Strict TypeScript**: All packages inherit `tsconfig.base.json` (`strict: true`, `exactOptionalPropertyTypes: true`, `noUncheckedIndexedAccess: true`). Avoid `any`, `as unknown as` escapes, and raw `eval`/shell execution.
4. **Honest Contracts**:
   - Never fabricate or invent **Valdevra.js** APIs while no upstream repository exists in this workspace. `ValdevraFrameworkAdapter` must stay explicitly blocked until the official specification is added.
   - Never claim in-memory adapters (`InMemoryStorageAdapter`, `InMemoryDatabaseAdapter`, `InMemoryCheckpointStore`, `InMemoryExecutionHistoryStore`) are durable across restarts, or that `ContractTestAiProvider` is a live LLM, or that the default `SandboxManager` provides OS/VM isolation.
   - Keep `@valdevra/ai` focused on provider-independent contracts and the native zero-dependency agent runtime/orchestration layer without bundling external LLM SDKs, remote transports, or external execution runtimes.
5. **Security by Default**: Guard mutating or sensitive operations through `AuthorizationEngine`, isolate third-party listeners/hooks, bound all in-memory logs and histories, and validate relative paths via `resolveSafeRelativePath`.

## Local Workflow

Install workspace dependencies with Bun (matching `bun.lock`) and run the full verification suite before opening a pull request:

```bash
bun install --frozen-lockfile
npm run check
```

Individual scripts:
- `npm run build:packages` — Compile all 16 workspace packages (`.js` + `.d.ts`).
- `npm run validate:packages` — Verify publish metadata, `VWS_IDENTITY` parity, workspace version lockstep, READMEs, dynamic ESM imports, zero unintended Node builtin imports, and zero circular dependencies.
- `npm run test:sdk` — Execute `node:test` unit, type-contract, integration, and E2E suites.
- `npm run bench` — Run the performance and ESM footprint benchmark suite.
- `npm run lint` — Run strict root TypeScript typechecking (`tsc --noEmit`).
- `npm run build` — Build the interactive verification workbench.

## Adding or Updating a Package

- Add or update unit tests under `packages/<name>/tests/*.test.ts`.
- Document public API changes in the package's `README.md`, `CHANGELOG.md`, and `docs/migration-guide.md` when contracts change.

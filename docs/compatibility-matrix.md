# VWS Documentation — Compatibility Matrix

| Framework / Target | Package | Availability | Supported Capabilities | Notes & Blockers |
| :--- | :--- | :--- | :--- | :--- |
| React + Vite | `@valdevra/frameworks` (`react-vite`) | Ready | SPA, Vite bundling, starter scaffold, manifest detection | Target runtime: `browser` |
| Next.js App Router | `@valdevra/frameworks` (`nextjs`) | Ready | SSR, App Router, API routes, manifest detection | Target runtimes: `node`, `browser`, `edge` |
| Node.js ESM Service | `@valdevra/frameworks` (`nodejs`) | Ready | ESM + TypeScript server, build plan, API routes | Target runtime: `node` |
| Valdevra.js | `@valdevra/frameworks` (`valdevra-js`) | **Blocked** | Compatibility contract & explicit `ValdevraFrameworkUnavailableError` only | **Missing external Valdevra.js repository / spec.** No Valdevra.js APIs are assumed or invented. |

## Persistence & Isolation Guarantees

| Subsystem | Implementation | Guarantee & Honest Scope |
| :--- | :--- | :--- |
| Storage | `InMemoryStorageAdapter` / `NodeStorageAdapter` (`./node`) | Isomorphic in-memory store with incremental stream byte quotas, atomic quota-safe `move`, `copy`, and Web Streams; Node disk adapter resolves strictly within the approved root, rejects `.` root keys, and blocks symlink escapes (including dangling symlinks and symlinked ancestors). |
| Database | `InMemoryDatabaseAdapter` | Explicit `scope` (`platform` / `project` / `module` / `external`), schema inspection, serialized `runInTransaction` queue, and `transactionCapabilities.isolationModel = 'atomic-snapshot'` (single-process rollback on error; not distributed SQL ACID). |
| Migrations | `MigrationRunner` | SemVer ordering, `planPending()` dry-run reporting, and `destructive` migration guard (`allowDestructive` opt-in). |
| Auth & API | `SessionManager` / `ApiRouter` | Single-process in-memory sessions using 256-bit cryptographically random tokens, bounded revoked-token retention, constant-time `timingSafeEqual`, and optional Web Crypto PBKDF2-SHA256 password hashing (`defaultHashSecret` remains a non-cryptographic FNV-1a helper for local tests). Cross-process durability requires an external IdP/session/rate store. |
| Sandbox | `SandboxManager` | Enforces project-scoped frozen RBAC principals, timeouts, and finite output size ceilings (`osLevelIsolation: false`; OS/VM isolation requires external container driver). |
| Workflows | `WorkflowEngine` + `InMemoryCheckpointStore` / `DatabaseCheckpointStore` | Step retries, timeouts, cancellation, workflow-scoped and in-flight deduplicated idempotency keys, verified `resume(runId)`, and bounded caches. `isDurableAcrossRestarts` reflects whether the backing adapter is durable (`kind !== 'in-memory'`). |
| Agents | `AgentSessionManager`, `InMemoryScopedMemoryStore`, `InMemoryAgentArtifactStore`, `ApprovalManager`, `InMemoryToolCredentialProvider`, `InMemoryKnowledgeRetriever` | Single-process in-memory defaults (`isDurableAcrossRestarts: false`) with project/user/agent isolation, redacted events/previews, and `ContractTestAiProvider` (`isTestStub: true`). Remote A2A (`RemoteAgentProvider`), browser automation (`BrowserInteractionProvider`), code execution (`CodeExecutionContract`), and deployment (`AgentDeploymentProvider`) are explicit provider contracts only. |
| Autonomous Generator | `AutonomousAppGenerator` | In-memory run and checkpoint store (`isDurableAcrossRestarts: false`). Uses deterministic defaults where live LLM/host providers are omitted; package installation, native test execution, and live deployments require external host providers and are disclosed in `DeliveryReport`. |

## Universal Language Support (`@valdevra/frameworks` / `@valdevra/valdevra-web-studio-sdk/languages`)

All built-in language adapters run safely inside web browsers for detection, source-file listing, and project inspection. None claim browser-side compilation or native execution.

| Language | Categories | Extensions | Detect / Inspect | Build / Execute in Browser | Requires External Execution |
| :--- | :--- | :--- | :---: | :---: | :---: |
| TypeScript (`typescript`) | web, backend | `.ts`, `.tsx`, `.mts`, `.cts` | Yes | No (toolchain/provider) | `false` (for browser targets) |
| JavaScript (`javascript`) | web, backend, scripting | `.js`, `.jsx`, `.mjs`, `.cjs` | Yes | No (raw eval disabled) | `false` (for browser targets) |
| HTML (`html`) | web | `.html`, `.htm` | Yes | N/A | `false` |
| CSS (`css`) | web | `.css`, `.scss`, `.sass`, `.less` | Yes | No (preprocessor) | `false` |
| Python (`python`) | backend, data, scripting | `.py`, `.pyi`, `.pyw` | Yes | No | `true` |
| Go (`go`) | backend, systems | `.go` | Yes | No | `true` |
| Rust (`rust`) | systems, backend | `.rs` | Yes | No | `true` |
| Java (`java`) | jvm, backend | `.java` | Yes | No | `true` |
| C# (`csharp`) | microsoft, backend, application | `.cs`, `.csx` | Yes | No | `true` |
| PHP (`php`) | backend, web | `.php`, `.phtml` | Yes | No | `true` |
| Ruby (`ruby`) | backend, scripting | `.rb`, `.rake`, `.gemspec` | Yes | No | `true` |
| SQL (`sql`) | data | `.sql` | Yes | No (requires DB adapter) | `true` |

## Browser vs. External Execution Boundary

- **Web-Only SDK Runtime**: `scripts/validate-monorepo.mjs` scans every compiled `packages/*/dist/**/*.js` module and rejects any `node:*` or bare Node builtin import outside the explicitly isolated `packages/infrastructure/dist/node.js` adapter.
- **External Execution Providers (`@valdevra/execution`)**: Native compilers, package installs (`npm`, `pnpm`, `yarn`, `pip`, `poetry`, `cargo`, `go-modules`, `maven`, `gradle`, `composer`, `bundler`, `nuget`), long-running backend runtimes, and OS-isolated containers connect via `ExternalExecutionProvider` (`locality`: `browser` | `remote` | `container` | `cloud` | `local-bridge`).

## Eight-Value Engineering Review

| Value | Verified Mechanisms |
| :--- | :--- |
| **Lightweight** | Zero third-party runtime dependencies inside the 16 SDK packages; `"sideEffects": false`; 23 tree-shakeable export entries on `@valdevra/valdevra-web-studio-sdk`. |
| **Independent** | No UI framework lock-in inside SDK packages; pluggable providers for storage, databases, auth, AI, runtimes, sandboxes, deployments, languages, and toolchains. |
| **Compatible** | ESM-first with strict `.d.ts` declarations, SemVer-checked npm compatibility inspector, explicit `LanguageCapabilities` flags, and graceful `detectBrowserCapabilities()`. |
| **Professional** | Strict TypeScript (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`), clean 16-package DAG, ADRs, migration guide, and honest blocker disclosures. |
| **Performance** | `createRequestDeduplicator()`, `FallbackWorkerTaskRunner` / `WorkerTaskRunner` contract, content-hash `BuildEngine` caching, and `benchmarks/sdk.bench.ts`. |
| **Secure** | Fail-closed RBAC across projects, filesystems, capabilities, APIs, deployments, and protected `production`/`staging` environments; frozen principals; 256-bit random session tokens and PBKDF2-SHA256 helper; path and symlink escape rejection; forbidden-key stripping; wildcard stripping in sandbox; schema-aware secret and error redaction. |
| **Fast** | Instant non-blocking in-memory defaults, sub-millisecond instance boot, and modular subpath imports to avoid loading unused subsystems. |
| **Stability** | 10-state `LifecycleManager`, LIFO `createDisposableGroup()`, cancellation tokens across builds/generator/sandbox/workflows, crash-isolated plugins/watchers, and bounded logs/history buffers. |

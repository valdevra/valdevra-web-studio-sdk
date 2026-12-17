# VWS Documentation — Subsystems & Domain Reference

This guide summarizes each SDK domain, its primary exports, and its explicit runtime/security guarantees.

---

## 1. Shared Foundations (`@valdevra/types`, `@valdevra/utilities`)
- **`@valdevra/types`**: Zero-dependency TypeScript contracts for IDs (`PrefixedId`), `Result<T, E>`, `ValdevraError` metadata, `LifecycleState`, `PermissionRule`, `EventRecord`, `ModuleManifest`, `PluginManifest`, and `ExtensionManifest`.
- **`@valdevra/utilities`**: Tree-shakeable subpath modules (`./identity`, `./object`, `./array`, `./resource`, `./async`, `./browser`, `./result`, `./validation`, `./version`, `./serialization`, `./path`) covering prefixed ID generation, prototype-pollution-safe `deepMerge`, LIFO `createDisposableGroup`, `CancellationToken`, `withTimeout`, `retryWithBackoff`, `createRequestDeduplicator`, `detectBrowserCapabilities`, `WorkerTaskRunner`, SemVer range checks, redacted JSON serialization, and `resolveSafeRelativePath`.

## 2. Core Platform & Configuration (`@valdevra/core`, `@valdevra/configuration`)
- **`@valdevra/core`**: `createStudio()` engine, `ServiceRegistry` (singleton & scoped DI tokens, cycle detection, reverse-order disposal), 10-state `LifecycleManager`, normalized `ValdevraError` hierarchy (`ValidationError`, `OperationalError`, `IntegrationError`), and `StructuredLogger` with recursive secret masking.
- **`@valdevra/configuration`**: `ConfigurationEngine` supporting typed schema validation, environment-specific overrides, deep-frozen immutable snapshots, versioned migrations, and `SecretReference` (`{ $secret: 'KEY' }`) redaction via `serializeSafe()`.

## 3. Security, Identity & Developer APIs (`@valdevra/security`, `@valdevra/authentication`, `@valdevra/api`)
- **`@valdevra/security`**: `AuthorizationEngine` implementing fail-closed RBAC with role inheritance (`viewer` -> `developer` -> `admin`), explicit allow/deny rule precedence (`deny` always wins), project scope isolation, and bounded `AuditEntry` logs.
- **`@valdevra/authentication`**: `AuthProvider` (`InMemoryCredentialAuthProvider`, `defaultHashSecret`) and `SessionManager` supporting TTL enforcement, per-subject eviction, token rotation (`refreshSession`), revocation (`SESSION_REVOKED`), and `SecurityPrincipal` projection.
- **`@valdevra/api`**: `ApiRouter` with typed path parameters, middleware chains, automatic Bearer session resolution, fail-closed `AuthorizationEngine` route guards, body validation, sliding-window rate limits (`429`), and normalized HTTP status error mapping (`400`, `401`, `403`, `404`, `429`, `500`).

## 4. Events, Hooks & Projects (`@valdevra/events`, `@valdevra/projects`)
- **`@valdevra/events`**: Priority-ordered `EventBus` with wildcard matching and error isolation, plus `HookManager` enforcing `AuthorizationEngine` permissions and timeouts across `STANDARD_HOOK_POINTS` (`SDK`, `PROJECT`, `CAPABILITY`, `PLUGIN`).
- **`@valdevra/projects`**: `ProjectManager` (technology metadata, lifecycle CRUD, clone, export/import, isolated `ProjectFilesystem`), `CapabilityRegistry` (dependency & conflict graph, config schema, framework compatibility checks, lifecycle hooks), `ModuleRegistry` (services + events cleanup), isolated `PluginHost` (least-privilege `plugin-sandbox` principal + timeout isolation), and `ExtensionRegistry`.

## 5. Storage, Filesystem & Database (`@valdevra/infrastructure`)
- **`StorageAdapter`**: `InMemoryStorageAdapter` and `NodeStorageAdapter` (`@valdevra/infrastructure/node`) supporting read/write/delete/copy/move, existence/metadata, and Web Streams (`ReadableStream<Uint8Array>`).
- **`ProjectFilesystem`**: Enforces `resolveSafeRelativePath` and RBAC checks on file/directory operations, copy/move, streaming, and content/path search.
- **`DatabaseAdapter` & `MigrationRunner`**: Scope-tagged (`platform | project | module | external`) connections, schema inspection (`inspectSchema`), atomic-snapshot transaction rollback (`InMemoryDatabaseAdapter`), SemVer-ordered migrations, `planPending()` dry-runs, and destructive-change opt-in guards (`allowDestructive`).

## 6. Framework Compatibility & Generation (`@valdevra/frameworks`, `@valdevra/generator`)
- **`@valdevra/frameworks`**: `FrameworkRegistry` with `ReactViteAdapter`, `NextJsAdapter`, `NodeJsAdapter`, version/compatibility checks (`detectVersion`, `checkCompatibility`), npm SemVer/ESM analyzer, plus `@valdevra/frameworks/languages` (`LanguageRegistry` with 12 honest adapters, `PackageManagerRegistry` with 12 detectors, `ToolchainRegistry`, and `TechnologyDetector`). `ValdevraFrameworkAdapter` remains explicitly **Blocked** (`ValdevraFrameworkUnavailableError`) while the Valdevra.js repository is external.
- **`@valdevra/generator`**: `GeneratorEngine` (template interpolation with `if`/`else`/`unless`, dry-run planning, cancellation, conflict strategies) and composable `BlueprintEngine` (`api-service`, `saas-dashboard`, `blog-cms`, `ecommerce-store`, `business-site`).

## 7. Execution, AI & Workflows (`@valdevra/execution`, `@valdevra/ai`, `@valdevra/workflows`)
- **`@valdevra/execution`**: `RuntimeManager` (managed process lifecycle & pluggable `RuntimeProvider`), `ExternalExecutionProvider` / `ExecutionProviderRegistry`, `SandboxManager` (timeout + output ceilings, explicitly flagging `osLevelIsolation: false`), `EnvironmentManager` (fail-closed staging/production protection + validation), checksummed `ArtifactRegistry` (`verify`, `prune`), cancellable cached `BuildEngine`, and RBAC-gated `DeploymentEngine` (`deploy`, `rollback`, `checkHealthAsync`, pluggable `DeploymentProvider`).
- **`@valdevra/ai`**: Provider-independent `AiRegistry`, `ContractTestAiProvider` (streaming, token usage, structured JSON helper), `InMemoryMemoryStore`, `ToolBroker` (RBAC + explicit human approval callback + timeout), and Valdevra Core contracts (`ProjectIntelligenceProvider`, `ContextRetriever`, `AgentSession`, `AgentTeam`, `EngineeringTaskPlan`).
- **`@valdevra/workflows`**: `WorkflowEngine` supporting sequential, parallel, and conditional steps, retries, timeouts, `CancellationToken`, idempotency keys, `DatabaseCheckpointStore`, and `resume(definition, runId)`.

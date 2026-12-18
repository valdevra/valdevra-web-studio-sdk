# VWS Documentation — Architecture & Package Dependency Graph

## 1. Strict Acyclic Package DAG (16 Packages)

Every dependency edge flows strictly downward with zero circular references:

1. **Tier 0 (Foundations)**
   - `@valdevra/types` (0 runtime deps)
   - `@valdevra/utilities` (`types`)
2. **Tier 1 (Platform Core)**
   - `@valdevra/core` (`types`, `utilities`)
   - `@valdevra/configuration` (`types`, `utilities`, `core`)
   - `@valdevra/security` (`types`, `utilities`, `core`)
   - `@valdevra/authentication` (`types`, `utilities`, `core`, `security`)
   - `@valdevra/api` (`types`, `utilities`, `core`, `security`, `authentication`)
   - `@valdevra/events` (`types`, `utilities`, `core`, `security`)
   - `@valdevra/infrastructure` (`types`, `utilities`, `core`, `security`)
3. **Tier 2 (Domain & Projects)**
   - `@valdevra/projects` (`types`, `utilities`, `core`, `configuration`, `security`, `events`, `infrastructure`)
   - `@valdevra/frameworks` (`types`, `utilities`, `core`, `projects`)
   - `@valdevra/generator` (`types`, `utilities`, `core`, `security`, `infrastructure`, `projects`, `frameworks`)
   - `@valdevra/execution` (`types`, `utilities`, `core`, `security`, `infrastructure`, `projects`)
   - `@valdevra/ai` (`types`, `utilities`, `core`, `security`, `projects`; `10` export entries covering provider routing, agent runtime, sessions, memory/artifacts, context, planning, evaluation, and interop contracts)
   - `@valdevra/workflows` (`types`, `utilities`, `core`, `events`)
4. **Tier 3 (Unified Facade)**
   - `@valdevra/valdevra-web-studio-sdk` (`packages/sdk`, re-exports all 15 domain packages + `VWS_IDENTITY` + `createStudioWorkspace()` / `createVwsWorkspace()` + `AutonomousAppGenerator` + `22` subpath exports including `./languages`, `./plugins`, `./extensions`, `./agents`, `./orchestration`, `./evaluation`, and `./autonomous-generator` — `23` export entries total including `.`)

## 1.5. Web-Only SDK vs. Universal Project Targets

- **SDK Implementation (Web-Only)**: All 16 workspace packages execute cleanly inside modern web browsers with zero accidental `node:*` or bare Node builtin imports (verified programmatically by `npm run validate:packages`, allowing only the explicit `packages/infrastructure/dist/node.js` host adapter).
- **Managed Projects (Universal)**: `@valdevra/frameworks` (`./languages`) provides extensible `LanguageRegistry` (12 built-in honest adapters), `PackageManagerRegistry` (12 detectors), `ToolchainRegistry`, `CodeIntelligenceProvider` contracts, and `TechnologyDetector`. Non-browser builds, dependency installs, and native runtimes delegate through `ExternalExecutionProvider` in `@valdevra/execution`.

## 2. Core Lifecycle State Machine

`LifecycleManager` enforces the 10-state transition graph:

```
created -> configured -> initializing -> initialized -> starting -> running
   │           │              │              │             │           │
   ▼           ▼              ▼              ▼             ▼           ▼
disposed     disposed       failed        disposed       failed     stopping -> stopped -> disposed
```

## 3. Security & Isolation Boundaries

- **Fail-Closed RBAC (`AuthorizationEngine`)**: Explicit `deny` rules override role grants, project scopes isolate principals to approved project IDs, hooks/filesystems/API routes/deployments/AI tools refuse privileged actions without a valid `SecurityPrincipal`.
- **Identity & API Routing (`SessionManager`, `ApiRouter`)**: `SessionManager` generates 256-bit cryptographically random bearer tokens, rotates and detects reuse of revoked tokens, and pairs with constant-time `timingSafeEqual` plus optional Web Crypto PBKDF2-SHA256 helpers (`hashSecretAsync` / `verifySecretAsync`). `ApiRouter` enforces strict `Bearer` authentication, declarative permission guards, malformed path decoding checks, body validation, bounded sliding-window rate limits, and redacted internal error responses.
- **Path Containment & Symlink Guards (`ProjectFilesystem`, `NodeStorageAdapter`, `ArtifactRegistry`, `GeneratorEngine`)**: `resolveSafeRelativePath` rejects `..` escapes, absolute paths, Windows drives, and null bytes. `NodeStorageAdapter` also rejects `.` root keys and verifies that targets, parent folders, and dangling symlinks never resolve outside the approved root directory.
- **Plugin, Sandbox & Tool Isolation (`PluginHost`, `SandboxManager`, `ToolBroker`)**: System, session, plugin, sandbox, and tool principals are frozen so untrusted handlers cannot mutate roles, scopes, or permissions. Plugins and sandbox tasks run with least-privilege `plugin-sandbox` principals bound to a single `projectId` inside `try/catch` + `withTimeout`. `ToolBroker` fails closed if an approval callback throws.
- **Execution & Deployment Gates (`DeploymentEngine`, `SandboxManager`)**: Production/staging targets require `deployment:deploy` for both `deploy()` and `rollback()`, double-rollbacks are rejected, and `checkHealthAsync()` delegates to live provider health hooks when registered. `SandboxManager` enforces timeouts, valid output byte limits, and discloses `osLevelIsolation: false`.
- **Secret Redaction**: `StructuredLogger` (including formatted error payloads), `ConfigurationEngine.serializeSafe` (including any schema field marked `secret: true` regardless of key name), and `EnvironmentManager.exportSafe` mask sensitive keys and `{ $secret }` references safely across nested arrays, circular graphs, and shared references.

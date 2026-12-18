# VWS Documentation — Migration Guide

This guide summarizes upgrade steps across **Valdevra Web Studio SDK (VWS)** workspace releases.

## Unreleased (Additive Extensions on `0.5.0`)

All additions below are additive and preserve the 16-package dependency DAG and existing exports:

- **Expanded Scopes & Hooks**: `ConfigCategory` adds `'agent' | 'workflow' | 'generator'` (`13` scopes total); `PermissionScope` adds `'agent' | 'memory' | 'artifact' | 'workflow' | 'generator'` (`17` scopes total) with conservative grants in `DEFAULT_ROLES`; `STANDARD_HOOK_POINTS` expands to `14` frozen groups (`SDK`, `PROJECT`, `CAPABILITY`, `MODULE`, `PLUGIN`, `EXTENSION`, `AGENT`, `MODEL`, `TOOL`, `GENERATOR`, `BUILD`, `TEST`, `DEPLOYMENT`, `WORKFLOW`).
- **Autonomous AI Agent System (`@valdevra/ai`)**: Expanded to `10` export entries (`.` plus `./agents`, `./sessions`, `./memory-artifacts`, `./context`, `./tools-extended`, `./planning`, `./runtime`, `./evaluation`, `./operations`). `ContractTestAiProvider.complete()` now terminates with `finishReason: 'stop'` when the trailing message has `role: 'tool'`, avoiding repeated `/tool` loops.
- **Autonomous Application Generator & Facade Subpaths (`@valdevra/valdevra-web-studio-sdk`)**: Expanded from `19` to `23` export entries (`.` plus `22` subpaths) by adding `./agents`, `./orchestration`, `./evaluation`, and `./autonomous-generator`. `StudioWorkspace` now exposes `modelRouter`, `toolsets`, `agentCredentials`, `agents`, `agentSessions`, `agentMemory`, `agentArtifacts`, `agentContext`, `agentApprovals`, `agentRuntime`, `planner`, `knowledge`, and `autonomousGenerator`, and calls `agents.disposeAll()` and `toolsets.disposeAll()` during `dispose()`.

## Renaming `@valdevra/studio-sdk` to `@valdevra/valdevra-web-studio-sdk`

Ahead of initial GitHub/npm publication, the unified public package was renamed to align with the official **Valdevra Web Studio SDK (VWS)** identity:

- Replace `package.json` dependency `"@valdevra/studio-sdk"` with `"@valdevra/valdevra-web-studio-sdk"`.
- Replace imports from `'@valdevra/studio-sdk'` (and `'@valdevra/studio-sdk/*'`) with `'@valdevra/valdevra-web-studio-sdk'` (and `'@valdevra/valdevra-web-studio-sdk/*'`).
- All runtime exports (`createStudioWorkspace`, `StudioWorkspace`, and all 18 subpath exports) remain intact. Canonical metadata is also exported as `VWS_IDENTITY`, and `createVwsWorkspace` is exported as an alias for `createStudioWorkspace`.
- Default workspace and studio names when omitted are now `'vws-workspace'` and `'Valdevra Web Studio'`.

## Upgrading from `0.4.0` to `0.5.0`

- **Fail-Closed Protected Environments (`@valdevra/execution`)**: When `EnvironmentManager` is constructed with an `AuthorizationEngine`, calling `define()` for `'production'` or `'staging'` without a `SecurityPrincipal` now throws `AuthorizationError` instead of skipping authorization. Pass an authorized principal with `deployment:deploy`.
- **Universal Project Metadata & Restore (`@valdevra/projects`)**: `ProjectTechnologyInfo.language`, `packageManager`, and `runtime` widened to `string` (plus optional `languages` and `projectType`). Call `ProjectManager.restore(projectId)` to transition `'archived'` projects back to `'active'`.
- **Build Cancellation & Diagnostics (`@valdevra/execution`)**: `BuildReport` now includes `cancelled: boolean` and `diagnostics: readonly BuildDiagnostic[]`. Pass `token?: CancellationToken` to `BuildEngine.buildProject()` and `GeneratorEngine.plan()`/`generate()`.
- **Universal Language Support (`@valdevra/frameworks`, `@valdevra/studio-sdk/languages`)**: Added `LanguageRegistry` (12 adapters), `PackageManagerRegistry` (12 detectors), `ToolchainRegistry`, `CodeIntelligenceProvider`, and `TechnologyDetector`. `@valdevra/studio-sdk` now exposes 19 export entries (`.` plus 18 subpaths).
- **Web-Only Utilities & External Execution**: Added `uniqueBy`, `groupBy`, `chunk`, `partition`, `createDisposableGroup`, `createRequestDeduplicator`, `detectBrowserCapabilities`, and `FallbackWorkerTaskRunner` to `@valdevra/utilities`, and `ExternalExecutionProvider` / `ExecutionProviderRegistry` + `DeploymentProvider` to `@valdevra/execution`.
- **Configuration Scopes (`@valdevra/types`)**: `ConfigCategory` now includes `'extension'` and `'language'` (10 scopes total).
- **Synchronized Workspace Version & Hardened Access Defaults**: All 16 packages now publish at `0.5.0` (matching the root manifest). `ProjectManager.getFilesystem()` no longer retains a one-shot creator principal; `ProjectManager.list()`, `ProjectManager.validate()`, and `BuildEngine.buildProject()` accept and enforce explicit `{ principal }` when `AuthorizationEngine` is active without a `defaultPrincipal`. `ProjectManager.create()` and `register()` validate project IDs and `rootPath === "projects/<id>"`. `ApiRouter` requires the `Bearer <token>` scheme (case-insensitive) and returns redacted `500` responses without internal causes. Principals returned by `createSystemPrincipal`, `SessionManager.toPrincipal`, `SandboxManager`, `PluginHost`, and `ToolBroker` are frozen.

## Upgrading from `0.3.0` to `0.4.0`

All additions in `0.4.0` are backwards-compatible at runtime for existing callers. Review the typed contract updates below if you implement custom adapters or construct reports directly.

### 1. Project Runtime Inference (`@valdevra/projects`)
- `ProjectManager.create()` now infers `technology.runtime` as `'node'` for `framework: 'nodejs'` (in addition to `'node-esm'`), `'hybrid'` for `'nextjs'`, and `'browser'` for other frameworks when `technology.runtime` is omitted.
- Pass an explicit `technology.runtime` override if your project runs on `'edge'` or a custom target.

### 2. Filesystem Watchers (`@valdevra/infrastructure`)
- `ProjectFilesystem.watch(listener, { prefix? })` subscribes to `created`, `updated`, `deleted`, `moved`, and `copied` mutations and returns an unsubscribe function.
- Exceptions thrown inside watcher listeners are isolated and do not abort the underlying mutation.

### 3. Generator & Blueprint Reports (`@valdevra/generator`)
- `TemplateDefinition` now accepts optional `directories`, `dependencies`, `devDependencies`, and declarative `postActions`.
- `GenerationPlan` now includes `directories`, `dependencies`, `devDependencies`, and `postActions`; `GenerationReport` also includes `createdDirectories`.
- `BlueprintApplyReport` now includes aggregated `modules`, `dependencies`, `devDependencies`, and `postActions`.
- Built-in blueprints expanded from 3 to 5 with `ecommerce-store` and `business-site`. If you use `createStudioWorkspace()`, the new `commerce:catalog` and `marketing:pages` capabilities are registered automatically. Custom setups should register those capabilities before applying the new blueprints.

### 4. Runtime Processes & Sandbox (`@valdevra/execution`)
- `RuntimeManager` adds pluggable `RuntimeProvider` support and managed lifecycle methods (`startProcess`, `stopProcess`, `getProcess`, `listProcesses`, `getProcessLogs`, `checkProcessHealth`, `shutdownAll`). Raw shell/`eval` execution remains disabled.
- `SandboxManager.run()` now passes a second `SandboxTaskContext` argument (`{ scopedPrincipal, env, token }`) and honors `policy.token` cancellation. Existing 1-argument callbacks `(scopedPrincipal) => ...` continue to work unchanged.
- `StudioWorkspace.dispose()` automatically calls `runtime.shutdownAll(systemPrincipal)` before stopping the studio instance.

### 5. AI Tool Calls & Valdevra Core Contracts (`@valdevra/ai`)
- `AiCompletionRequest.tools` and `AiCompletionResponse.toolCalls` add typed tool-calling contracts. `ContractTestAiProvider` handles `/tool <name> [json]` directives deterministically for offline testing.
- `ToolBroker` records bounded invocation history accessible via `getHistory(projectId?)`.
- Additional Valdevra Core contracts (`ProjectIndexer`, `SkillDefinition`, `KnowledgeReference`, `ExecutionHistoryStore`, `TaskDelegation`, `AgentExecutionContext`, `AgentExecutor`, `CodeReviewReport`, `TestResultSummary`, `DebugSession`, `DefaultProjectIntelligenceProvider`) are exported from `@valdevra/ai` and `@valdevra/studio-sdk`.

### 6. Workflow Run Tracking (`@valdevra/workflows`)
- `WorkflowEngine` exposes `getRun(runId)` and `listRuns(workflowId?)` backed by a bounded in-memory map.
- `WorkflowCheckpointStore` adds optional `list(workflowId?)` and `delete(runId)` methods, implemented by both `InMemoryCheckpointStore` and `DatabaseCheckpointStore`.

## Upgrading from `0.2.0` to `0.3.0`
- Session creation moved into `@valdevra/authentication` (`SessionManager`) and HTTP-style routing moved into `@valdevra/api` (`ApiRouter`).
- Replace direct subpath assumptions with the 18 export entries defined in `packages/sdk/package.json` (`.` plus 17 subpaths).

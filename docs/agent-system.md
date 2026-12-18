# VWS Documentation — Autonomous AI Agent System

`@valdevra/ai` implements a zero-dependency, browser-safe autonomous agent runtime alongside provider-agnostic **Valdevra Core** contracts. All subsystems remain accessible either directly from `@valdevra/ai` (`10` export entries) or via `@valdevra/valdevra-web-studio-sdk` (`./agents`, `./orchestration`, `./evaluation`).

## Subpath Exports

- `@valdevra/ai` — Full package barrel
- `@valdevra/ai/agents` — `AGENT_TYPES`, `VALID_AGENT_TRANSITIONS`, `canTransitionAgentState`, `validateAgentDefinition`, `AgentRegistry`
- `@valdevra/ai/sessions` — `AgentSessionManager` (18 event types, 5-scope working state, snapshots)
- `@valdevra/ai/memory-artifacts` — `InMemoryScopedMemoryStore` (`ScopedMemoryStore`) and versioned `InMemoryAgentArtifactStore` (`AgentArtifactStore`)
- `@valdevra/ai/context` — `ContextManager`, `ContextCache`, `estimateTokenCount`, event compaction
- `@valdevra/ai/tools-extended` — `InMemoryToolCredentialProvider`, `ToolsetRegistry`, `ApprovalManager`, `createAgentTool`, `createToolsFromApiSpec`
- `@valdevra/ai/planning` — `PlanningEngine` (DAG validation, topological order, ready tasks, revisions, ReAct trace)
- `@valdevra/ai/runtime` — `AgentRuntime`, callback/plugin hooks, request/response processors, streaming, delegation, transfer, and 5 multi-agent orchestrators
- `@valdevra/ai/evaluation` — `AgentRecorder`, `AgentReplayer`, `AgentEvaluator`, `AgentTelemetryCollector`
- `@valdevra/ai/operations` — `InMemoryKnowledgeRetriever`, recording/replay/evaluation/telemetry, and explicit remote/browser/code-exec/deployment contracts

Unified facade aliases:

- `@valdevra/valdevra-web-studio-sdk/agents`
- `@valdevra/valdevra-web-studio-sdk/orchestration`
- `@valdevra/valdevra-web-studio-sdk/evaluation`

## Capability & Honesty Status

| Capability | Primary Types / Classes | Status | Notes & Boundaries |
| :--- | :--- | :--- | :--- |
| Model routing | `ModelRouter`, `AiRegistry` | Implemented | Filters/ranks by capability, latency tier, cost, and context tokens; prefers non-stub providers by default. |
| Default AI provider | `ContractTestAiProvider` | Implemented (In-Memory / Local Stub Default) | `isTestStub: true`. Deterministic offline echo, `/tool <name> [json]`, and `/json {...}` directives; terminates after tool results. |
| Agent registry & lifecycle | `AgentRegistry`, `validateAgentDefinition` | Implemented | 13 agent types, 9 lifecycle states, declarative JSON loading (`registerFromJson`), prototype-pollution key rejection. |
| Sessions & 5-scope working state | `AgentSessionManager` | Implemented (In-Memory / Local Stub Default) | `isDurableAcrossRestarts = false`. Scopes: `project < user < agent < session < temp`; snapshots, redacted events, project/user isolation guards. |
| Long-term scoped memory | `InMemoryScopedMemoryStore` | Implemented (In-Memory / Local Stub Default) | `isDurableAcrossRestarts = false`. Strictly separated from session working state; lexical + importance ranking with project/user/agent isolation. |
| Versioned agent artifacts | `InMemoryAgentArtifactStore` | Implemented (In-Memory / Local Stub Default) | `isDurableAcrossRestarts = false`. Text and `Uint8Array` payloads, version history, owner/shared isolation, session cleanup. |
| Context assembly & caching | `ContextManager`, `ContextCache` | Implemented | Preserves pinned items (warning if budget exceeded), supports TTL/prefix invalidation, compression hooks, and event compaction. |
| Tools, toolsets & credentials | `ToolBroker`, `ToolsetRegistry`, `InMemoryToolCredentialProvider`, `createAgentTool`, `createToolsFromApiSpec` | Implemented (In-Memory / Local Stub Default) | RBAC, retries, validation, namespaced collision rollback, expiring/revocable credentials (raw values omitted from `listMetadata`), explicit API executor. |
| Human-in-the-loop approvals | `ApprovalManager`, `AgentRuntime.resume` | Implemented (In-Memory / Local Stub Default) | `isDurableAcrossRestarts = false`. Redacted input previews, TTL expiry, double-decision guard, continuation pause/resume. |
| Planning & ReAct tracing | `PlanningEngine` | Implemented | DFS cycle detection (`DependencyError`), topological sort, ready tasks, versioned revisions, progress/completion checks, thought/action/observation trace. |
| Multi-agent orchestration | `AgentRuntime` (`runSequential`, `runParallel`, `runLoop`, `runDynamic`, `runCustom`) | Implemented | Bounded parallel concurrency, `ParallelBranchConflict` detection, anti-cycle dynamic routing, delegation depth cap, transfer, and streaming (`streamRun`). |
| Knowledge retrieval | `InMemoryKnowledgeRetriever` | Implemented (In-Memory / Local Stub Default) | `isDurableAcrossRestarts = false`. Implements `ContextRetriever` with overlap chunking, TF scoring, and metadata filtering. |
| Recording, replay & evaluation | `AgentRecorder`, `AgentReplayer`, `AgentEvaluator`, `AgentTelemetryCollector` | Implemented | Redacted traces, explicit `nondeterministic` boundary markers, dataset scoring & regression diffs, `captureSensitiveContent = false` default. |
| Remote agent interoperability (A2A) | `AgentInteropRegistry`, `RemoteAgentProvider`, `AgentCard` | Contract / Provider Interface Only | No bundled network transport; throws `REMOTE_AGENT_PROVIDER_MISSING` until a provider is registered. |
| Browser automation | `BrowserInteractionProvider` | Contract / Provider Interface Only | `requiresExternalRuntime: true`; callers supply an external host adapter. |
| Code execution | `CodeExecutionContract` | Contract / Provider Interface Only | Explicit `osLevelIsolation` flag; no raw shell or `eval` bundled. |
| Agent deployment | `AgentDeploymentProvider` | Contract / Provider Interface Only | `requiresExternalInfrastructure: true`; callers supply a host deployment adapter. |

## Security & Isolation Notes

- `AgentRuntime` freezes a project-scoped `SecurityPrincipal` on every `run`, `resume`, `delegateTask`, and `transferControl` call so tools and sub-agents cannot mutate roles or cross project boundaries.
- Session working state and long-term memory are separate subsystems (`AgentSessionManager` vs. `ScopedMemoryStore`), so transient scratch values do not pollute long-term recall.
- Sensitive keys inside events, approval previews, recorder traces, and telemetry spans are automatically masked via `redactObject`. `AgentTelemetryCollector` disables raw prompt/response capture unless opted in.
- On `StudioWorkspace.dispose()`, all registered agents (`agents.disposeAll()`) and installed toolsets (`toolsets.disposeAll()`) are cleaned up alongside runtime processes and the studio lifecycle.

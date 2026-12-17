# `@valdevra/ai`

- **Domain:** AI & Valdevra Core Contracts
- **Category:** Provider Registry, Streaming, ToolBroker & Engineering Contracts
- **Status:** Implemented
- **Dependencies:** `@valdevra/types`, `@valdevra/utilities`, `@valdevra/core`, `@valdevra/security`, `@valdevra/projects`

## Purpose
Defines provider-independent `AiProvider` contracts (`complete`, `streamComplete`, `listModels`, token usage metrics), `AiRegistry` with `completeStructured`, deterministic `ContractTestAiProvider`, Valdevra Core contracts (`ProjectIntelligenceProvider`, `ContextRetriever`, `MemoryStore`/`InMemoryMemoryStore`, `AgentDefinition`, `AgentSession`, `AgentTeam`, `EngineeringTaskPlan`), and approval + RBAC-gated `ToolBroker`.

## Security Boundaries & Limitations
- `ContractTestAiProvider` is a local contract-testing stub (`isTestStub: true`), not a live LLM endpoint.
- `ToolBroker` requires both `tool:execute` RBAC approval and explicit human approval callback when `requiresApproval: true`.
- Agent reasoning and autonomous orchestration remain in **Valdevra Core** rather than duplicated in the SDK.

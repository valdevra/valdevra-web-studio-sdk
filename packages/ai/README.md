# `@valdevra/ai`

- **Domain:** AI & Autonomous Agents
- **Category:** Provider Routing, Agent Runtime, Planning, Evaluation & Valdevra Core Contracts
- **Status:** Implemented
- **Dependencies:** `@valdevra/types`, `@valdevra/utilities`, `@valdevra/core`, `@valdevra/security`, `@valdevra/projects`

## Purpose
Defines provider-independent `AiProvider` contracts (`complete`, `streamComplete`, `listModels`, token usage metrics), `AiRegistry` with `completeStructured`, capability-aware `ModelRouter`, deterministic `ContractTestAiProvider`, Valdevra Core contracts, and a native zero-dependency autonomous agent system across `10` export entries (`.` plus `./agents`, `./sessions`, `./memory-artifacts`, `./context`, `./tools-extended`, `./planning`, `./runtime`, `./evaluation`, and `./operations`).

## Security Boundaries & Limitations
- `ContractTestAiProvider` is a local contract-testing stub (`isTestStub: true`), not a live LLM endpoint.
- `AgentSessionManager`, `InMemoryScopedMemoryStore`, `InMemoryAgentArtifactStore`, `InMemoryToolCredentialProvider`, `ApprovalManager`, and `InMemoryKnowledgeRetriever` are in-memory defaults (`isDurableAcrossRestarts: false`).
- `ToolBroker` enforces `tool:execute` RBAC, credential scoping, and explicit approval callbacks; `AgentRuntime` freezes a project-scoped `SecurityPrincipal` on every run and pauses/resumes cleanly for unapproved tools.
- Remote agent interoperability (`RemoteAgentProvider`), browser automation (`BrowserInteractionProvider`), code execution (`CodeExecutionContract`), and agent deployment (`AgentDeploymentProvider`) are explicit provider contracts with no bundled network transport, shell, or external runtime.

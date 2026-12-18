# Security Policy — Valdevra Web Studio SDK (VWS)

## Supported Versions

Security fixes are applied to the latest minor release line of `@valdevra/valdevra-web-studio-sdk` and its companion `@valdevra/*` workspace packages.

| Version | Supported |
| :--- | :---: |
| `0.5.x` | Yes |
| `< 0.5.0` | No |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues or pull requests.

Instead, report vulnerabilities privately using **GitHub Security Advisories** (**Security -> Advisories -> Report a vulnerability**) on this repository. Include:

- Affected package(s) and version(s)
- A clear description of the vulnerability and potential impact
- Minimal reproduction steps or proof-of-concept
- Any suggested remediation, if known

You can expect an initial acknowledgment within 3 business days and status updates until a fix or coordinated disclosure is published.

## Scope & Runtime Security Boundaries

When evaluating security behavior, note the documented design guarantees in `VWS Documentation` ([`docs/architecture.md`](./docs/architecture.md) and [`docs/compatibility-matrix.md`](./docs/compatibility-matrix.md)):

- **In-scope**: Bypassing `AuthorizationEngine` RBAC/project-scope isolation, path traversal or symlink escapes in `ProjectFilesystem` / `NodeStorageAdapter` / `GeneratorEngine`, prototype pollution in `deepMerge` / `safeJsonParse`, token verification flaws in `SessionManager` / `ApiRouter`, cross-project/user/agent isolation flaws in `AgentSessionManager` / `InMemoryScopedMemoryStore` / `InMemoryAgentArtifactStore` / `InMemoryToolCredentialProvider`, approval-gate bypasses in `ToolBroker` / `ApprovalManager` / `AutonomousAppGenerator`, or secret leakage in `StructuredLogger` / `ConfigurationEngine.serializeSafe()` / `EnvironmentManager.exportSafe()` / agent event logs.
- **Non-durable / non-isolated defaults**: `InMemoryStorageAdapter`, `InMemoryDatabaseAdapter`, `SessionManager`, `InMemoryCheckpointStore`, `AgentSessionManager`, `InMemoryScopedMemoryStore`, `InMemoryAgentArtifactStore`, `ApprovalManager`, `InMemoryToolCredentialProvider`, `InMemoryKnowledgeRetriever`, and `AutonomousAppGenerator` run state are single-process in-memory stores (`isDurableAcrossRestarts: false`). `ContractTestAiProvider` is an offline contract-testing stub (`isTestStub: true`), and `SandboxManager` enforces in-process capability/timeout/output limits (`osLevelIsolation: false`); OS/VM isolation and remote agent/browser/code/deployment execution require external host providers.

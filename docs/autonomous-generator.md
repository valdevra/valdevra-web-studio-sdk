# VWS Documentation — Autonomous Application Generator

`AutonomousAppGenerator` (exported from `@valdevra/valdevra-web-studio-sdk` and `@valdevra/valdevra-web-studio-sdk/autonomous-generator`, and pre-wired onto `StudioWorkspace.autonomousGenerator`) coordinates a structured 30-stage application generation lifecycle on top of existing VWS SDK primitives (`ProjectManager`, `BlueprintEngine`, `GeneratorEngine`, `TechnologyDetector`, `FrameworkRegistry`, `BuildEngine`, `PlanningEngine`, `ApprovalManager`, and `InMemoryKnowledgeRetriever`).

## Operating Modes

| Mode | Behavior |
| :--- | :--- |
| `autonomous` | Runs all 30 stages without pausing unless an approval gate, quality gate failure, or cancellation occurs. |
| `supervised` | Pauses with checkpoints after stages `05-execution-plan`, `08-system-architecture`, `21-change-impact`, and `26-security-and-review` (or custom `supervisedCheckpoints`). |
| `interactive` | Pauses after every executed stage; callers may pass `feedback` on `resume()`. |
| `targeted` | Requires an existing `projectId`; runs only targeted stages (intake, requirements, plan, workspace load, indexing, feature workflow edits, impact, verification, report) to avoid overwriting unrelated files. |
| `existing_project` | Requires an existing `projectId`; preserves the existing framework and runs discovery/architecture indexing plus incremental feature updates and verification. |

Call `continueProject({ projectId, objective, principal, ... })` as a shorthand for incremental evolution of an existing project, and `analyzeProjectImpact(projectId, changedPaths, principal)` to compute direct and transitive reverse-import blast radius.

## Mandatory Quality Gates (6)

Quality gates block completion (`status: 'failed'`, `errorCode: 'QUALITY_GATE_FAILED'`) when failed—they are never silently bypassed.

1. `requirements` (stage `02`) — Requires non-empty derived requirements and a non-trivial idea (`>= 4` characters).
2. `architecture` (stage `08`, or failed early at `07`) — Confirms a resolved target framework and fails honestly if `valdevra-js` is requested (`ValdevraFrameworkUnavailableError`).
3. `data-contracts` (stage `11`) — Verifies generated domain interfaces and runtime type guards.
4. `build` (stage `23`) — Executes `BuildEngine.buildProject()` and publishes a verifiable build artifact.
5. `tests` (stage `25`) — Runs an injected `providers.testRunner` when supplied. Without one, passes with warnings (`requiresExternalExecution: true`), or fails when `requireExternalTestExecution: true`.
6. `security` (stage `26`) — Scans workspace files for hardcoded keys/passwords, `eval(`, and `.innerHTML =`, plus optional `providers.securityScanner` and `providers.codeReviewer`. Any `high` finding fails the gate.

## 30-Stage Lifecycle

| Group | Stages |
| :--- | :--- |
| **Discovery** | `01-idea-intake`, `02-requirements-analysis`, `03-domain-modeling`, `04-scope-and-constraints`, `05-execution-plan` |
| **Architecture** | `06-team-formation`, `07-technology-selection`, `08-system-architecture`, `09-project-workspace`, `10-repository-indexing` |
| **Contracts** | `11-data-schema`, `12-api-contracts`, `13-auth-and-rbac`, `14-config-and-env` |
| **Implementation** | `15-scaffold-blueprint`, `16-core-domain-code`, `17-backend-services`, `18-frontend-shell`, `19-feature-workflows`, `20-package-manifest`, `21-change-impact` |
| **Verification** | `22-static-checks`, `23-build-verification`, `24-test-generation`, `25-test-execution`, `26-security-and-review` |
| **Delivery** | `27-docs-and-readme`, `28-deployment-readiness`, `29-delivery-report`, `30-handover-checkpoint` |

## Controls, Checkpoints & Approvals

- **Lifecycle controls**: `start`, `pause`, `resume(runId, { feedback?, skipRemainingPauses?, token? })`, `retryFailedStage`, `cancel`, `getRun`, `listRuns`.
- **RBAC**: `start()` requires `generator:execute` on the caller's `SecurityPrincipal` via `AuthorizationEngine`.
- **Approval policy gates**: Pauses with `status: 'waiting_approval'` before `destructiveChanges` (stage `19`), `targetEnvironment: 'production'` (stage `28`), or any caller-listed category in `approvalCategories` (`architecture`, `migration`, `dependency`, `production`). Approving and calling `resume()` continues; rejecting cancels the run with `GENERATOR_APPROVAL_REJECTED`.
- **Pluggable providers**: Supply `providers.testRunner`, `providers.codeReviewer`, `providers.securityScanner`, or per-stage `providers.stageHandlers` to replace deterministic defaults with live host/LLM tooling.

## Honest Disclosures

- **Run state durability**: `isDurableAcrossRestarts = false`; checkpoints and runs live in memory unless persisted externally.
- **Deterministic defaults vs. live LLM synthesis**: Out of the box, stages such as requirements parsing, domain modeling, contracts, domain/API/feature modules, and smoke-test synthesis run deterministically (`backing: 'deterministic_default'`) with no live network or LLM calls.
- **DeliveryReport honesty**: Stage `29` compiles `implemented`, `partiallyImplemented`, `unimplemented`, `requiresExternalExecution`, and `honestyNotice` so callers can tell which stages ran real SDK execution, which used deterministic local defaults, and which still require an external host (dependency installation, native test execution, and live remote deployment).
- **Valdevra.js blocker**: Requesting `framework: 'valdevra-js'` (or `'valdevra'` / `'valdevra.js'`) blocks stage `07` honestly with `VALDEVRA_FRAMEWORK_SOURCE_MISSING`.

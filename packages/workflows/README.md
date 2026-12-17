# `@valdevra/workflows`

- **Domain:** Workflow Orchestration
- **Category:** Reliable Sequential, Parallel & Resumable Execution
- **Status:** Implemented
- **Dependencies:** `@valdevra/types`, `@valdevra/utilities`, `@valdevra/core`, `@valdevra/events`

## Purpose
Executes sequential, parallel (`branches`), and conditional (`when`) workflow definitions with exponential backoff retries, step timeouts, cancellation tokens, idempotency deduplication, checkpoint saving, and `resume(definition, runId)` recovery via `InMemoryCheckpointStore` or `DatabaseCheckpointStore`.

## Security Boundaries & Limitations
- `InMemoryCheckpointStore.isDurableAcrossRestarts` is `false`.
- `DatabaseCheckpointStore.isDurableAcrossRestarts` reports `true` only when backed by a non-in-memory `DatabaseAdapter`.

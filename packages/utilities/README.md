# `@valdevra/utilities`

**Domain:** Shared Foundations  
**Category:** Categorized Core Utilities  
**Phase:** Phase 1 (Implemented)  
**Dependencies:** `@valdevra/types`

## Purpose
Provides focused, tree-shakeable utility modules organized into strict categories with zero external runtime dependencies.

## Categories & Subpath Exports
- `@valdevra/utilities/identity` — Branded ID generation, ID validation, ISO timestamps, `ResourceRef` builders
- `@valdevra/utilities/object` — Prototype-pollution-safe `deepMerge`, `deepFreeze`, `pickKeys`, `omitKeys`
- `@valdevra/utilities/array` — `uniqueBy`, `groupBy`, `chunk`, `partition`
- `@valdevra/utilities/resource` — `Disposable` contracts and LIFO `createDisposableGroup`
- `@valdevra/utilities/async` — `CancellationToken`, `withTimeout`, `retryWithBackoff`, `runWithConcurrency`, `measureExecution`, `createRequestDeduplicator`
- `@valdevra/utilities/browser` — `detectBrowserCapabilities`, `WorkerTaskRunner`, `FallbackWorkerTaskRunner`
- `@valdevra/utilities/result` — `ok`, `err`, `isOk`, `isErr`, `unwrapOr`
- `@valdevra/utilities/validation` — Type guards & lightweight `validateFields` rules
- `@valdevra/utilities/version` — SemVer parser, comparator, `satisfiesRange` (`^`, `~`, `>=`, `<=`, `>`, `<`, `=`, `||`)
- `@valdevra/utilities/serialization` — Circular-safe `safeJsonStringify` with automatic sensitive key redaction & `safeJsonParse`
- `@valdevra/utilities/path` — Path normalization and traversal-safe `resolveSafeRelativePath` / `assertSafePath`

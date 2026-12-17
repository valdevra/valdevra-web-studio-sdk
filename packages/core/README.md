# `@valdevra/core`

**Domain:** Core Platform Services  
**Category:** Engine, DI, Lifecycle, Errors & Logging  
**Phase:** Phase 1 (Implemented)  
**Dependencies:** `@valdevra/types`, `@valdevra/utilities`

## Purpose
Provides isolated SDK instance creation (`createStudio`), lightweight typed service registration & dependency injection (`ServiceRegistry`, `ServiceScope`), the 10-state `LifecycleManager`, structured `ValdevraError` hierarchy, and secret-redacting `StructuredLogger`.

## Subpath Exports
- `@valdevra/core` — Full core surface
- `@valdevra/core/errors` — `ValdevraError` subclasses & `normalizeError`
- `@valdevra/core/logging` — `StructuredLogger`, `MemoryLogTransport`, `ConsoleLogTransport`, `redactSensitiveData`
- `@valdevra/core/lifecycle` — `LifecycleManager`, `ALLOWED_TRANSITIONS`
- `@valdevra/core/di` — `ServiceRegistry`, `ServiceScope`, `createServiceToken`
- `@valdevra/core/studio` — `StudioInstance`, `createStudio`

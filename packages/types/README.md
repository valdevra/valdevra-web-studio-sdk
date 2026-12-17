# `@valdevra/types`

**Domain:** Shared Foundations  
**Category:** Type Contracts  
**Phase:** Phase 1 (Implemented)  
**Runtime Dependencies:** None

## Purpose
Zero-overhead, strict TypeScript contract definitions shared across all Valdevra Web Studio SDK (VWS) packages. Contains no runtime code so consuming packages incur zero bundle cost when importing types.

## Public API
- Identity & Versioning: `Brand`, `SdkId`, `ProjectId`, `InstanceId`, `CorrelationId`, `TimestampIso`, `ResourceRef`, `SemVer`, `PackageDescriptor`, `ImplementationStatus`
- Results & Errors: `Result`, `Ok`, `Err`, `ErrorCategory`, `ErrorSeverity`, `SerializedError`
- Lifecycle & DI: `LifecycleState`, `LifecycleTransition`, `LifecycleHooks`, `Disposable`, `Initializable`, `Startable`, `ServiceLifetime`, `ServiceToken`
- Platform: `LogLevel`, `LogRecord`, `LogTransport`, `Logger`, `ConfigCategory`, `ConfigEnvironment`, `SecretReference`, `ConfigSnapshot`, `ConfigValidationIssue`, `PermissionScope`, `EventEnvelope`, `ExtensionManifestBase`

## Compatibility Policy
Pure TypeScript types targeting ES2022 and strict `verbatimModuleSyntax`.

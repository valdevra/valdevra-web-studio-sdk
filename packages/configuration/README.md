# `@valdevra/configuration`

**Domain:** Configuration & Project Management  
**Category:** Configuration Engine  
**Phase:** Phase 1 (Implemented)  
**Dependencies:** `@valdevra/types`, `@valdevra/utilities`, `@valdevra/core`

## Purpose
Typed schema definition, nested validation, environment-specific overrides, schema version migration, deep-frozen immutable snapshots, and secret-safe serialization (`SecretReference` + `SecretProvider`).

## Subpath Exports
- `@valdevra/configuration` — Full configuration engine API
- `@valdevra/configuration/schema` — `defineConfigSchema`, `validateConfig`, `migrateConfigData`
- `@valdevra/configuration/secrets` — `InMemorySecretProvider`, `createSecretRef`, `isSecretRef`, `redactConfigSecrets`, `resolveSecretRefs`
- `@valdevra/configuration/engine` — `ConfigurationEngine`

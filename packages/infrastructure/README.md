# `@valdevra/infrastructure`

- **Domain:** Storage, Filesystem, Database & Migrations
- **Category:** Provider-Independent Persistence Abstractions
- **Status:** Implemented
- **Dependencies:** `@valdevra/types`, `@valdevra/utilities`, `@valdevra/core`, `@valdevra/security`

## Purpose
Supplies isomorphic `StorageAdapter` (`InMemoryStorageAdapter`) and Node-only `NodeStorageAdapter` (`@valdevra/infrastructure/node`), traversal-safe and RBAC-guarded `ProjectFilesystem` (read, write, copy, move, search, streaming), `DatabaseAdapter` with explicit `DatabaseScope` isolation (`platform`, `project`, `module`, `external`) and schema inspection, plus SemVer `MigrationRunner` with `planPending()` dry-run and destructive migration guards.

## Security Boundaries & Limitations
- `ProjectFilesystem` and `NodeStorageAdapter` enforce `resolveSafeRelativePath` containment to prevent directory escapes and cross-project file access.
- `InMemoryDatabaseAdapter` implements `atomic-snapshot` single-process rollback; distributed SQL ACID isolation requires a relational adapter.

## Example
```ts
import { InMemoryStorageAdapter, ProjectFilesystem } from '@valdevra/infrastructure';

const fs = new ProjectFilesystem({ projectId: 'p1', storage: new InMemoryStorageAdapter() });
await fs.writeText('src/hello.ts', 'export const hi = true;');
await fs.copyFile('src/hello.ts', 'src/hello.bak.ts');
```

# `@valdevra/security`

- **Domain:** Security & Governance
- **Category:** RBAC, Policies, Isolation & Audit Trail
- **Status:** Implemented
- **Dependencies:** `@valdevra/types`, `@valdevra/utilities`, `@valdevra/core`

## Purpose
Implements role inheritance (`DEFAULT_ROLES`: `viewer`, `developer`, `admin`, `owner`, `agent`, `plugin-sandbox`), explicit `allow` / `deny` `PolicyRule` precedence, `projectScopes` boundary isolation, fail-closed `authorizeOrThrow()`, and bounded `AuditEntry` inspection.

## Security Boundaries & Limitations
- Explicit `deny` rules override any role or explicit `allow` grant.
- Frontend visibility checks must never replace server/domain enforcement via `AuthorizationEngine`.

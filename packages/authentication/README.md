# `@valdevra/authentication`

- **Domain:** Security & Identity
- **Category:** Authentication Contracts & Session Lifecycle
- **Status:** Implemented (in-memory provider; pluggable external IdP contract)
- **Dependencies:** `@valdevra/types`, `@valdevra/utilities`, `@valdevra/core`, `@valdevra/security`

## Purpose
Provides framework-independent `AuthProvider` interfaces, credential/token verification, time-bounded `SessionManager` lifecycle (issue, verify, rotate/refresh, revoke), and safe conversion of authenticated subjects into `SecurityPrincipal` instances consumed by `@valdevra/security`.

## Security Boundaries & Limitations
- Sessions stored in `SessionManager` are in-memory and single-process; distributed or cross-restart deployments must back `AuthProvider` with an external IdP or persistent session store.
- Never stores plaintext secrets inside `AuthSession` payloads.

## Example
```ts
import { InMemoryCredentialAuthProvider, SessionManager } from '@valdevra/authentication';

const auth = new InMemoryCredentialAuthProvider();
auth.registerAccount('dev@valdevra.dev', 'secret-pass', {
  id: 'usr_dev',
  displayName: 'Dev',
  kind: 'user',
  roles: ['developer'],
});

const sessions = new SessionManager();
sessions.registerProvider(auth);
const session = await sessions.signInWithCredentials('in-memory-credentials', {
  identifier: 'dev@valdevra.dev',
  secret: 'secret-pass',
});
const principal = sessions.resolvePrincipal(session.token);
```

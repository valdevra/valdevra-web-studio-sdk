# `@valdevra/api`

- **Domain:** Developer APIs & Routing Contracts
- **Category:** Framework-Independent Endpoint Dispatch, Middleware & Guards
- **Status:** Implemented
- **Dependencies:** `@valdevra/types`, `@valdevra/utilities`, `@valdevra/core`, `@valdevra/security`, `@valdevra/authentication`

## Purpose
Defines framework-independent `ApiEndpointDefinition`, `ApiMiddleware`, path-parameter matching, bearer token resolution through `SessionManager`, fail-closed RBAC guards via `AuthorizationEngine`, sliding-window rate limits, and normalized JSON error responses.

## Security Boundaries & Limitations
- In-memory rate limiting tracks hits per process; multi-instance deployments require an external shared rate-limit store.
- Always maps `AuthenticationError` (401), `AuthorizationError` (403), `ValidationError` (400), and `RateLimitExceededError` (429) without exposing raw internal stacks in default JSON payloads.

## Example
```ts
import { ApiRouter } from '@valdevra/api';

const router = new ApiRouter();
router.register({
  id: 'health',
  method: 'GET',
  path: '/health',
  handler: () => ({ ok: true }),
});
const res = await router.dispatch({ method: 'GET', path: '/health' });
```

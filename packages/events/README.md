# `@valdevra/events`

- **Domain:** Events & Extensibility
- **Category:** EventBus & Prioritized HookManager
- **Status:** Implemented
- **Dependencies:** `@valdevra/types`, `@valdevra/utilities`, `@valdevra/core`, `@valdevra/security`

## Purpose
Provides prioritized async/sync `EventBus` with wildcard subscriptions, once listeners, bounded history, and listener error isolation, alongside `HookManager` and `STANDARD_HOOK_POINTS` covering all 14 standard hook groups and 15 `HookCategory` values (`sdk`, `project`, `capability`, `module`, `plugin`, `extension`, `agent`, `model`, `tool`, `generator`, `build`, `test`, `deployment`, `workflow`, and `custom`) with fail-closed `AuthorizationEngine` verification, timeouts, and cancellation tokens.

## Security Boundaries & Limitations
- Hooks declaring `requiredPermission` fail closed when `AuthorizationEngine` or `SecurityPrincipal` is absent.

## Example
```ts
import { EventBus, HookManager, STANDARD_HOOK_POINTS } from '@valdevra/events';

const events = new EventBus();
const hooks = new HookManager();
hooks.register({ point: STANDARD_HOOK_POINTS.PROJECT.AFTER_CREATE, category: 'project', handler: () => {} });
```

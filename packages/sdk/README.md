# `@valdevra/valdevra-web-studio-sdk`

- **Full Name:** Valdevra Web Studio SDK (`VWS`)
- **SDK Reference:** VWS SDK
- **Domain:** Unified Public SDK
- **Category:** Facade & Tree-Shakeable Subpath Exports
- **Status:** Implemented
- **Dependencies:** All 15 downstream `@valdevra/*` domain packages

## Purpose
Exposes `VWS_IDENTITY`, `createStudioWorkspace()` (aliased as `createVwsWorkspace()`), `AutonomousAppGenerator`, and all VWS SDK subsystems in one strongly-typed workspace, alongside `22` modular subpath exports (`23` export entries including `.`):

- `.` — Full unified VWS SDK surface
- `./types`, `./utilities`, `./core`, `./configuration`
- `./security`, `./authentication`, `./api`
- `./events`, `./infrastructure`, `./projects`, `./plugins`, `./extensions`
- `./frameworks`, `./languages`, `./generator`
- `./execution`, `./ai`, `./agents`, `./orchestration`, `./evaluation`, `./autonomous-generator`, `./workflows`

## Installation
```bash
npm install @valdevra/valdevra-web-studio-sdk
```

## Security Boundaries & Limitations
- Uses fail-closed `AuthorizationEngine` defaults across projects, hooks, API routes, filesystems, AI tools, protected environments, and production deployments.
- Discloses `valdevra-js` framework adapter status explicitly as `blocked` until the Valdevra.js repository is connected.
- See **VWS Documentation** in [`docs/README.md`](https://github.com/valdevra/valdevra-web-studio-sdk/blob/main/docs/README.md) for the complete architecture, compatibility matrix, and migration guide.

## Example
```ts
import { createStudioWorkspace } from '@valdevra/valdevra-web-studio-sdk';

const ws = createStudioWorkspace({ name: 'vws-app' });
await ws.start();
const { project } = await ws.createProject({ name: 'App', blueprintId: 'api-service' });
await ws.dispose();
```

# `@valdevra/projects`

- **Domain:** Project & Extensibility Systems
- **Category:** ProjectManager, Capabilities, Modules, Plugins & Extensions
- **Status:** Implemented
- **Dependencies:** `@valdevra/types`, `@valdevra/utilities`, `@valdevra/core`, `@valdevra/configuration`, `@valdevra/security`, `@valdevra/events`, `@valdevra/infrastructure`

## Purpose
Manages the central `ProjectRecord` entity (`create`, `initialize`, `validate`, `clone`, `exportProject`, `importProject`, `archive`, `delete`) with `ProjectTechnologyInfo` and isolated `ProjectFilesystem` instances, composable `CapabilityRegistry` dependency/conflict resolution + config schema validation, `ModuleRegistry` install/activate/deactivate/uninstall, error-isolated single-project `PluginHost` (`install`, `activate`, `deactivate`, `update`, `uninstall`, `execute`), and declarative `ExtensionRegistry`.

## Security Boundaries & Limitations
- All project CRUD and module/plugin mutations verify caller permissions via `AuthorizationEngine` when configured.
- `PluginHost` runs each plugin with an isolated `plugin-sandbox` principal scoped strictly to its single target `projectId` and bounded by `timeoutMs`.

## Example
```ts
import { createStudioWorkspace } from '@valdevra/valdevra-web-studio-sdk';

const ws = createStudioWorkspace({ name: 'Demo Studio' });
await ws.start();
const proj = await ws.projects.create({ name: 'Demo', framework: 'react-vite' });
await ws.capabilities.enableForProject(ws.projects, proj.id, ['security:rbac']);
await ws.dispose();
```

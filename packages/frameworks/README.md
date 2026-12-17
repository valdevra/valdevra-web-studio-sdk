# `@valdevra/frameworks`

- **Domain:** Framework Compatibility
- **Category:** Adapter Registry, Universal Languages (`./languages`), npm Inspector & Valdevra.js Policy
- **Status:** Partially Implemented (`valdevra-js` Blocked)
- **Dependencies:** `@valdevra/types`, `@valdevra/utilities`, `@valdevra/core`, `@valdevra/projects`

## Purpose
Registers framework-independent adapters for React + Vite (`react-vite`), Next.js App Router (`nextjs`), and Node.js ESM (`nodejs`), provides `inspectPackageCompatibility()` for SemVer/ESM/CJS validation, exposes universal multi-language inspection via `@valdevra/frameworks/languages` (`LanguageRegistry` with 12 honest adapters, `PackageManagerRegistry` with 12 detectors, `ToolchainRegistry`, `CodeIntelligenceProvider`, and `TechnologyDetector`), and defines the explicit `ValdevraFrameworkAdapter` boundary.

## Blockers & Limitations
- `ValdevraFrameworkAdapter` has `availability = 'blocked'` and throws `ValdevraFrameworkUnavailableError` on scaffold/build calls because no Valdevra.js source repository or API specification is connected in this workspace.
- Imported projects preserve their native framework without forced migration.

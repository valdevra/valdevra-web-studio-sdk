# `@valdevra/generator`

- **Domain:** Project Generation & Blueprints
- **Category:** Template Engine & Composable Blueprints
- **Status:** Implemented
- **Dependencies:** `@valdevra/types`, `@valdevra/utilities`, `@valdevra/core`, `@valdevra/security`, `@valdevra/infrastructure`, `@valdevra/projects`, `@valdevra/frameworks`

## Purpose
Renders templates with `{{variable}}` interpolation and `{{#if flag}}...{{else}}...{{/if}}` / `{{#unless}}` conditionals inside safe project paths, supports `fail` / `skip` / `overwrite` conflict strategies and `dryRun` file planning, and provides composable `BlueprintEngine` inheritance (`api-service`, `saas-dashboard`, `blog-cms`, `ecommerce-store`, `business-site`).

## Security Boundaries & Limitations
- Writes strictly through `ProjectFilesystem` with caller `SecurityPrincipal` checks and traversal prevention.

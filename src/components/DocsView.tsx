import { VWS_IDENTITY } from '@valdevra/valdevra-web-studio-sdk';
import { ADR_RECORDS, SDK_PACKAGES, STATUS_LABEL } from '../data/sdkCatalog';

const QUICKSTART_SNIPPET = `import { VWS_IDENTITY, createStudioWorkspace } from '${VWS_IDENTITY.packageName}';

const workspace = createStudioWorkspace({ name: 'acme-vws' });
await workspace.start();

const { project } = await workspace.createProject({
  name: 'Billing Dashboard',
  blueprintId: 'saas-dashboard',
});

console.log(VWS_IDENTITY.sdkReference, project.status);
await workspace.dispose();`;

export function DocsView() {
  return (
    <div className="space-y-8 max-w-4xl">
      <section className="space-y-2">
        <h1 className="text-xl font-semibold text-slate-900">
          {VWS_IDENTITY.documentationName}
        </h1>
        <p className="text-sm text-slate-600">
          Technical reference, governance files, and architecture decisions for <span className="font-medium text-slate-800">{VWS_IDENTITY.fullName}</span> (<span className="font-mono text-slate-800 sm:whitespace-nowrap">{VWS_IDENTITY.packageName}</span>).
        </p>
      </section>

      <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-3">
        <h2 className="text-base font-semibold text-slate-900">
          {VWS_IDENTITY.sdkReference} Quickstart
        </h2>
        <pre className="p-4 rounded-lg bg-slate-950 text-slate-100 text-xs font-mono overflow-x-auto leading-relaxed">
          {`npm install ${VWS_IDENTITY.packageName}\n\n${QUICKSTART_SNIPPET}`}
        </pre>
      </section>

      <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-3">
        <h2 className="text-base font-semibold text-slate-900">
          Repository &amp; Documentation Index
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-slate-700">
          <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
            <div className="font-mono font-semibold text-slate-900">README.md &amp; docs/README.md</div>
            <div className="mt-1">Project identity, installation, quickstart, honest runtime boundaries, and the VWS Documentation landing index.</div>
          </div>
          <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
            <div className="font-mono font-semibold text-slate-900">docs/architecture.md</div>
            <div className="mt-1">16-package strict acyclic DAG, 10-state Lifecycle FSM, and security boundaries.</div>
          </div>
          <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
            <div className="font-mono font-semibold text-slate-900">docs/subsystems.md</div>
            <div className="mt-1">Domain-by-domain contracts across Foundations, Core, Auth/API, Storage, Execution, AI, and Workflows.</div>
          </div>
          <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
            <div className="font-mono font-semibold text-slate-900">docs/agent-system.md</div>
            <div className="mt-1">Autonomous agent runtime, 5-scope sessions, scoped memory, versioned artifacts, planning, and evaluation.</div>
          </div>
          <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
            <div className="font-mono font-semibold text-slate-900">docs/autonomous-generator.md</div>
            <div className="mt-1">30-stage <code className="font-mono">AutonomousAppGenerator</code>, 5 modes, 6 quality gates, checkpoints, and honest delivery reports.</div>
          </div>
          <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
            <div className="font-mono font-semibold text-slate-900">docs/compatibility-matrix.md</div>
            <div className="mt-1">Framework adapter support matrix, 12-language disclosures, and durability/isolation guarantees.</div>
          </div>
          <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
            <div className="font-mono font-semibold text-slate-900">docs/developer-guide.md</div>
            <div className="mt-1">Subpath exports, testing layers, SemVer deprecation policy, CI validation, and the release workflow.</div>
          </div>
          <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
            <div className="font-mono font-semibold text-slate-900">docs/migration-guide.md</div>
            <div className="mt-1">Release upgrade notes and the <code className="font-mono">@valdevra/studio-sdk</code> to <code className="font-mono">{VWS_IDENTITY.packageName}</code> rename.</div>
          </div>
          <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
            <div className="font-mono font-semibold text-slate-900">CONTRIBUTING.md &amp; CODE_OF_CONDUCT.md</div>
            <div className="mt-1">Acyclic DAG standards, strict TypeScript conventions, community conduct, and <code className="font-mono">npm run check</code>.</div>
          </div>
          <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
            <div className="font-mono font-semibold text-slate-900">SECURITY.md, LICENSE &amp; CHANGELOG.md</div>
            <div className="mt-1">Private vulnerability reporting, MIT license, and versioned release history.</div>
          </div>
        </div>
      </section>

      <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
        <h2 className="text-base font-semibold text-slate-900">
          Valdevra.js Native Integration Status
        </h2>
        <p className="text-sm text-slate-700 leading-relaxed">
          Inspection of the repository confirmed that no Valdevra.js source code or npm package is present in the current workspace. Per the SDK engineering rules, framework-specific APIs have not been invented. The SDK core remains framework-independent, and <code className="font-mono text-slate-900">ValdevraFrameworkAdapter</code> in <code className="font-mono text-slate-900">@valdevra/frameworks</code> is explicitly marked <span className="font-medium text-rose-700">Blocked</span> (throwing <code className="font-mono text-slate-900">ValdevraFrameworkUnavailableError</code>) until the Valdevra.js repository is attached.
        </p>
      </section>

      <section className="space-y-4">
        <h2 className="text-base font-semibold text-slate-900">Architecture Decision Records</h2>
        <div className="space-y-4">
          {ADR_RECORDS.map((adr) => (
            <article key={adr.id} className="bg-white border border-slate-200 rounded-lg p-6 space-y-2">
              <div className="flex items-baseline justify-between gap-4">
                <h3 className="text-sm font-semibold text-slate-900">
                  <span className="font-mono text-sky-700 mr-2">{adr.id}</span>
                  {adr.title}
                </h3>
                <span className="text-xs font-medium text-emerald-700">{adr.status}</span>
              </div>
              <p className="text-sm text-slate-600">
                <strong className="font-medium text-slate-800">Context:</strong> {adr.context}
              </p>
              <p className="text-sm text-slate-600">
                <strong className="font-medium text-slate-800">Decision:</strong> {adr.decision}
              </p>
              <p className="text-sm text-slate-600">
                <strong className="font-medium text-slate-800">Consequences:</strong> {adr.consequences}
              </p>
            </article>
          ))}
        </div>
      </section>

      <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
        <h2 className="text-base font-semibold text-slate-900">Package Inventory Summary</h2>
        <div className="divide-y divide-slate-100">
          {SDK_PACKAGES.map((pkg) => (
            <div key={pkg.name} className="py-3 flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <span className="font-mono text-sm font-medium text-slate-900">{pkg.name}</span>
                <span className="ml-2 text-xs text-slate-500">
                  {pkg.domain} · Phase {pkg.phase}
                </span>
              </div>
              <span className="text-xs font-medium text-slate-700">{STATUS_LABEL[pkg.status]}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

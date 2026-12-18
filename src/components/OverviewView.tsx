import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import type { ImplementationStatus, PackageDescriptor } from '@valdevra/types';
import { VWS_IDENTITY } from '@valdevra/valdevra-web-studio-sdk';
import {
  ADR_RECORDS,
  RISK_REGISTER,
  ROADMAP_PHASES,
  SDK_PACKAGES,
  STATUS_LABEL,
} from '../data/sdkCatalog';

function statusTextClass(status: ImplementationStatus): string {
  switch (status) {
    case 'implemented':
      return 'text-emerald-700 font-medium';
    case 'blocked':
      return 'text-rose-700 font-medium';
    case 'partially_implemented':
    case 'experimental':
      return 'text-amber-700 font-medium';
    default:
      return 'text-slate-500 font-medium';
  }
}

export function OverviewView() {
  const [selectedPkg, setSelectedPkg] = useState<PackageDescriptor>(SDK_PACKAGES[15] ?? SDK_PACKAGES[2]!);
  const [phaseFilter, setPhaseFilter] = useState<'all' | 'phase1' | 'upcoming'>('all');
  const [copiedInstall, setCopiedInstall] = useState(false);

  const installCommand = `npm install ${VWS_IDENTITY.packageName}`;

  const handleCopyInstall = async () => {
    const copyWithFallback = (): boolean => {
      const input = document.createElement('textarea');
      input.value = installCommand;
      input.setAttribute('readonly', '');
      input.className = 'sr-only';
      document.body.appendChild(input);
      input.select();
      const copied = document.execCommand('copy');
      document.body.removeChild(input);
      return copied;
    };

    try {
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(installCommand);
        } catch {
          if (!copyWithFallback()) {
            setCopiedInstall(false);
            return;
          }
        }
      } else if (!copyWithFallback()) {
        setCopiedInstall(false);
        return;
      }
      setCopiedInstall(true);
      window.setTimeout(() => setCopiedInstall(false), 2000);
    } catch {
      setCopiedInstall(false);
    }
  };

  const filteredPhases = ROADMAP_PHASES.filter((item) => {
    if (phaseFilter === 'phase1') return item.phase <= 1;
    if (phaseFilter === 'upcoming') return item.phase >= 2;
    return true;
  });

  const readyPkgCount = SDK_PACKAGES.filter((p) => p.status === 'implemented').length;
  const partialPkgCount = SDK_PACKAGES.length - readyPkgCount;
  const maxPhase = ROADMAP_PHASES.reduce((max, item) => Math.max(max, item.phase), 0);

  return (
    <div className="space-y-8">
      {/* Full SDK Architecture Summary Strip */}
      <section aria-labelledby="discovery-heading" className="space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-4">
          <div>
            <h1 id="discovery-heading" className="text-xl font-semibold text-slate-900">
              {VWS_IDENTITY.fullName}
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Web-only 16-package acyclic SDK monorepo supporting universal multi-language projects, live verification, and honest external blocker tracking.
            </p>
          </div>
          <div className="text-xs text-slate-500 font-mono tabular-nums">
            ESM-first · Strict TypeScript · 0 Circular Deps
          </div>
        </div>

        {/* Canonical VWS Project Identity Strip */}
        <div
          aria-label="Project identity"
          className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4"
        >
          <dl className="grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-3 text-xs">
            <div>
              <dt className="text-slate-500">Short Name</dt>
              <dd className="mt-0.5 font-mono font-semibold text-slate-900">{VWS_IDENTITY.shortName}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Technical ID</dt>
              <dd className="mt-0.5 font-mono font-semibold text-slate-900">{VWS_IDENTITY.identifier}</dd>
            </div>
            <div>
              <dt className="text-slate-500">SDK Reference</dt>
              <dd className="mt-0.5 font-medium text-slate-900">{VWS_IDENTITY.sdkReference}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Documentation</dt>
              <dd className="mt-0.5 font-medium text-slate-900">{VWS_IDENTITY.documentationName}</dd>
            </div>
          </dl>

          <div className="flex items-center justify-between gap-3 px-3.5 py-2 rounded-md bg-slate-950 text-slate-100 font-mono text-xs min-w-0">
            <code className="truncate">{installCommand}</code>
            <button
              type="button"
              onClick={handleCopyInstall}
              aria-label={copiedInstall ? 'Install command copied' : 'Copy install command'}
              className="inline-flex items-center gap-1.5 px-2 py-1 rounded text-[11px] font-sans font-medium bg-slate-800 text-slate-100 hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0"
            >
              {copiedInstall ? (
                <>
                  <Check className="h-3 w-3 text-emerald-400" aria-hidden="true" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" aria-hidden="true" />
                  <span>Copy</span>
                </>
              )}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <div className="text-xs text-slate-500">Workspace Packages</div>
            <div className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
              {SDK_PACKAGES.length}
            </div>
            <div className="mt-1 text-xs text-emerald-700">
              {readyPkgCount} Ready · {partialPkgCount} Partial (Valdevra.js blocked)
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <div className="text-xs text-slate-500">Phases Implemented</div>
            <div className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
              0–{maxPhase}
            </div>
            <div className="mt-1 text-xs text-slate-500">Strict DAG with tsc -b build</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <div className="text-xs text-slate-500">Architecture Decisions</div>
            <div className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
              {ADR_RECORDS.length}
            </div>
            <div className="mt-1 text-xs text-slate-500">Accepted &amp; enforced in code</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <div className="text-xs text-slate-500">Valdevra.js Adapter</div>
            <div className="mt-2 text-2xl font-semibold text-rose-700">Blocked</div>
            <div className="mt-1 text-xs text-slate-500">Source repo not connected</div>
          </div>
        </div>
      </section>

      {/* Interactive Package Dependency Graph + Contract Inspector */}
      <section aria-labelledby="dag-heading" className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 flex flex-col">
          <div>
            <h2 id="dag-heading" className="text-base font-semibold text-slate-900">
              Package Dependency Graph
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Select any of the 16 workspace packages to inspect its domain, exports, and strict downward dependencies.
            </p>
          </div>

          <div className="mt-5 space-y-2.5 max-h-[520px] overflow-y-auto pr-1" aria-label="Workspace packages">
            {SDK_PACKAGES.map((pkg) => {
              const isSelected = selectedPkg.name === pkg.name;
              return (
                <button
                  key={pkg.name}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => setSelectedPkg(pkg)}
                  className={`w-full text-left px-4 py-3 rounded-lg border transition-colors flex items-center justify-between gap-4 ${
                    isSelected
                      ? 'bg-sky-50/70 border-sky-500 text-slate-900'
                      : 'bg-slate-50/60 border-slate-200 text-slate-800 hover:bg-slate-100/70'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-slate-900 truncate">
                        {pkg.name}
                      </span>
                      <span className="text-xs text-slate-500 font-mono tabular-nums">
                        v{pkg.version}
                      </span>
                    </div>
                    <div className="mt-1 text-xs text-slate-500 truncate">
                      {pkg.domain} · Phase {pkg.phase}
                      {pkg.dependencies.length > 0
                        ? ` · Deps: ${pkg.dependencies.join(', ')}`
                        : ' · Zero runtime dependencies'}
                    </div>
                  </div>
                  <span className={`text-xs whitespace-nowrap shrink-0 ${statusTextClass(pkg.status)}`}>
                    {STATUS_LABEL[pkg.status]}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <aside
          aria-label="Selected package contract"
          className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6 flex flex-col justify-between"
        >
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
              <div className="min-w-0">
                <div className="text-xs text-slate-500">Package Contract</div>
                <h3 className="mt-1 text-base font-semibold font-mono text-slate-900 break-all">
                  {selectedPkg.name}
                </h3>
              </div>
              <span className={`text-xs whitespace-nowrap shrink-0 pt-0.5 ${statusTextClass(selectedPkg.status)}`}>
                {STATUS_LABEL[selectedPkg.status]}
              </span>
            </div>

            <div>
              <div className="text-xs font-medium text-slate-500">Domain &amp; Milestone</div>
              <p className="mt-1 text-sm text-slate-800">
                {selectedPkg.domain} · Phase {selectedPkg.phase}
              </p>
            </div>

            <div>
              <div className="text-xs font-medium text-slate-500">Responsibility</div>
              <p className="mt-1 text-sm text-slate-700 leading-relaxed">{selectedPkg.purpose}</p>
            </div>

            <div>
              <div className="text-xs font-medium text-slate-500">Workspace Dependencies</div>
              <p className="mt-1 text-sm font-mono text-slate-800">
                {selectedPkg.dependencies.length > 0
                  ? selectedPkg.dependencies.join(', ')
                  : 'None (Leaf contract package)'}
              </p>
            </div>

            <div>
              <div className="text-xs font-medium text-slate-500">ESM Subpath Exports</div>
              <p className="mt-1 text-sm font-mono text-slate-800 leading-relaxed">
                {selectedPkg.exports.join(' · ')}
              </p>
            </div>
          </div>

          <div className="mt-6 pt-4 border-t border-slate-100 text-xs text-slate-500">
            All workspace packages declare <span className="font-mono text-slate-700">"sideEffects": false</span> for tree-shaking.
          </div>
        </aside>
      </section>

      {/* Implementation Roadmap Table */}
      <section aria-labelledby="roadmap-heading" className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 id="roadmap-heading" className="text-base font-semibold text-slate-900">
              Incremental Implementation Roadmap (Phases 0–{maxPhase})
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Explicit milestone tracking distinguishing implemented work from provider-default, planned, and blocked domains.
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg" role="group" aria-label="Filter phases">
            {(
              [
                ['all', 'All Phases'],
                ['phase1', 'Phase 0–1'],
                ['upcoming', `Phase 2–${maxPhase}`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={phaseFilter === key}
                onClick={() => setPhaseFilter(key)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  phaseFilter === key
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-6">Phase</th>
                <th className="py-3 px-4">Milestone</th>
                <th className="py-3 px-4">Scope</th>
                <th className="py-3 px-4">Deliverables</th>
                <th className="py-3 px-6 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filteredPhases.map((row) => (
                <tr key={row.phase} className="hover:bg-slate-50/80 transition-colors">
                  <td className="py-3 px-6 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                    Phase {row.phase}
                  </td>
                  <td className="py-3 px-4 font-medium text-slate-900 whitespace-nowrap">
                    {row.title}
                  </td>
                  <td className="py-3 px-4 text-slate-600">{row.scope}</td>
                  <td className="py-3 px-4 text-slate-600">{row.deliverables}</td>
                  <td className={`py-3 px-6 text-right whitespace-nowrap ${statusTextClass(row.status)}`}>
                    {STATUS_LABEL[row.status]}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Risk Register */}
      <section aria-labelledby="risks-heading" className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200">
          <h2 id="risks-heading" className="text-base font-semibold text-slate-900">
            Phase 0 Risk Register
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-6">ID</th>
                <th className="py-3 px-4">Identified Risk</th>
                <th className="py-3 px-4">Severity</th>
                <th className="py-3 px-6">Mitigation</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {RISK_REGISTER.map((risk) => (
                <tr key={risk.id} className="hover:bg-slate-50/80">
                  <td className="py-3 px-6 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                    {risk.id}
                  </td>
                  <td className="py-3 px-4 font-medium text-slate-900">{risk.risk}</td>
                  <td
                    className={`py-3 px-4 whitespace-nowrap font-medium ${
                      risk.severity === 'High' ? 'text-rose-700' : 'text-amber-700'
                    }`}
                  >
                    {risk.severity}
                  </td>
                  <td className="py-3 px-6 text-slate-600">{risk.mitigation}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

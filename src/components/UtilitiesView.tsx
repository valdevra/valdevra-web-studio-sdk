import { useState } from 'react';
import {
  createId,
  deepMerge,
  resolveSafeRelativePath,
  satisfiesRange,
} from '@valdevra/utilities';

export function UtilitiesView() {
  const [prefix, setPrefix] = useState('proj');
  const [generatedId, setGeneratedId] = useState<string>(() => createId('proj'));
  const [idError, setIdError] = useState<string | null>(null);

  const [rootDir, setRootDir] = useState('/workspaces/project-alpha');
  const [relPath, setRelPath] = useState('src/components/App.tsx');

  const [versionInput, setVersionInput] = useState('1.4.2');
  const [rangeInput, setRangeInput] = useState('^1.2.0');

  const pathResult = resolveSafeRelativePath(rootDir, relPath);
  const semverMatch = satisfiesRange(versionInput, rangeInput);

  const mergeDemo = deepMerge(
    { framework: 'valdevra', build: { minify: true, target: 'es2022' } },
    JSON.parse('{"__proto__":{"hacked":true},"build":{"minify":false}}') as Record<string, unknown>,
  );

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-lg font-semibold text-slate-900">
          Categorized Shared Utilities (<span className="font-mono">@valdevra/utilities</span>)
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Interactive verification of identity generation, traversal-safe path resolution, SemVer range matching, and prototype-safe merging.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Safe Path Guard */}
        <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <h2 className="text-base font-semibold text-slate-900">Path Traversal Guard</h2>
          <div className="space-y-3">
            <div>
              <label htmlFor="util-root" className="block text-xs font-medium text-slate-600 mb-1">
                Approved Workspace Root
              </label>
              <input
                id="util-root"
                type="text"
                value={rootDir}
                onChange={(e) => setRootDir(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label htmlFor="util-rel" className="block text-xs font-medium text-slate-600 mb-1">
                Project-Relative Path (try <span className="font-mono">../../etc/passwd</span>)
              </label>
              <input
                id="util-rel"
                type="text"
                value={relPath}
                onChange={(e) => setRelPath(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg"
              />
            </div>
          </div>
          <div
            data-testid="path-guard-result"
            className={`p-3 rounded-lg border text-xs font-mono break-words ${
              pathResult.ok
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            {pathResult.ok ? `Allowed: ${pathResult.value}` : `Blocked: ${pathResult.error}`}
          </div>
        </section>

        {/* SemVer Compatibility */}
        <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <h2 className="text-base font-semibold text-slate-900">SemVer Range Evaluator</h2>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="util-ver" className="block text-xs font-medium text-slate-600 mb-1">
                Package Version
              </label>
              <input
                id="util-ver"
                type="text"
                value={versionInput}
                onChange={(e) => setVersionInput(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label htmlFor="util-range" className="block text-xs font-medium text-slate-600 mb-1">
                Compatibility Range (supports <span className="font-mono">||</span> OR)
              </label>
              <input
                id="util-range"
                type="text"
                value={rangeInput}
                onChange={(e) => setRangeInput(e.target.value)}
                placeholder="^1.2.0 || ^2.0.0"
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg"
              />
            </div>
          </div>
          <div
            data-testid="semver-result"
            className={`p-3 rounded-lg border text-xs font-mono break-words ${
              semverMatch
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-amber-50 border-amber-200 text-amber-800'
            }`}
          >
            satisfiesRange("{versionInput}", "{rangeInput}") =&gt; {String(semverMatch)}
          </div>
        </section>

        {/* Branded ID Generator */}
        <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <h2 className="text-base font-semibold text-slate-900">Branded Identity Generator</h2>
          <div className="flex items-end gap-3">
            <div className="flex-1">
              <label htmlFor="util-prefix" className="block text-xs font-medium text-slate-600 mb-1">
                Prefix (2–16 lowercase chars)
              </label>
              <input
                id="util-prefix"
                type="text"
                value={prefix}
                onChange={(e) => setPrefix(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg"
              />
            </div>
            <button
              type="button"
              onClick={() => {
                try {
                  setGeneratedId(createId(prefix));
                  setIdError(null);
                } catch (err) {
                  setIdError(err instanceof Error ? err.message : String(err));
                }
              }}
              className="px-4 py-2 text-sm font-medium bg-sky-600 text-white rounded-lg hover:bg-sky-700 transition-colors whitespace-nowrap shrink-0"
            >
              Generate ID
            </button>
          </div>
          <div
            data-testid="generated-id-result"
            role={idError ? 'alert' : undefined}
            className={`p-3 rounded-lg border text-xs font-mono break-words ${
              idError
                ? 'bg-rose-50 border-rose-200 text-rose-800'
                : 'bg-slate-50 border-slate-200 text-slate-800'
            }`}
          >
            {idError ?? generatedId}
          </div>
        </section>

        {/* Prototype-Pollution Safe Deep Merge */}
        <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <h2 className="text-base font-semibold text-slate-900">Prototype-Safe Deep Merge</h2>
          <p className="text-xs text-slate-600">
            Incoming <span className="font-mono">__proto__</span>, <span className="font-mono">constructor</span>, and <span className="font-mono">prototype</span> keys are stripped automatically.
          </p>
          <pre className="p-3 rounded-lg bg-slate-950 text-slate-100 text-xs font-mono overflow-x-auto">
            {JSON.stringify(mergeDemo, null, 2)}
          </pre>
        </section>
      </div>
    </div>
  );
}

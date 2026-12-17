import type { Result, SemVer } from '@valdevra/types';
import { err, ok } from './result.ts';

const SEMVER_REGEX =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export function parseSemVer(raw: string): Result<SemVer, string> {
  const trimmed = raw.trim();
  const match = SEMVER_REGEX.exec(trimmed);
  if (!match) {
    return err(`Invalid SemVer string: "${raw}"`);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const prerelease = match[4] ? match[4].split('.') : undefined;
  const build = match[5] ? match[5].split('.') : undefined;

  return ok({
    major,
    minor,
    patch,
    ...(prerelease ? { prerelease } : {}),
    ...(build ? { build } : {}),
  });
}

export function formatSemVer(v: SemVer): string {
  const base = `${v.major}.${v.minor}.${v.patch}`;
  const pre = v.prerelease && v.prerelease.length > 0 ? `-${v.prerelease.join('.')}` : '';
  const build = v.build && v.build.length > 0 ? `+${v.build.join('.')}` : '';
  return `${base}${pre}${build}`;
}

export function compareSemVer(a: SemVer, b: SemVer): -1 | 0 | 1 {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;

  const aPre = a.prerelease ?? [];
  const bPre = b.prerelease ?? [];
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    const segA = aPre[i];
    const segB = bPre[i];
    if (segA === undefined) return -1;
    if (segB === undefined) return 1;
    if (segA === segB) continue;
    const numA = /^\d+$/.test(segA) ? Number(segA) : null;
    const numB = /^\d+$/.test(segB) ? Number(segB) : null;
    if (numA !== null && numB !== null) return numA < numB ? -1 : 1;
    if (numA !== null) return -1;
    if (numB !== null) return 1;
    return segA < segB ? -1 : 1;
  }
  return 0;
}

function satisfiesAndGroup(v: SemVer, group: string): boolean {
  const trimmed = group.trim();
  if (trimmed === '*' || trimmed === '' || trimmed === 'latest') return true;

  const clauses = trimmed.split(/\s+/).filter(Boolean);
  for (const clause of clauses) {
    if (clause.startsWith('^')) {
      const target = parseSemVer(clause.slice(1));
      if (!target.ok) return false;
      const t = target.value;
      if (compareSemVer(v, t) < 0) return false;
      if (t.major > 0 && v.major !== t.major) return false;
      if (t.major === 0 && t.minor > 0 && (v.major !== 0 || v.minor !== t.minor)) return false;
      if (t.major === 0 && t.minor === 0 && (v.major !== 0 || v.minor !== 0 || v.patch !== t.patch)) {
        return false;
      }
      continue;
    }

    if (clause.startsWith('~')) {
      const target = parseSemVer(clause.slice(1));
      if (!target.ok) return false;
      const t = target.value;
      if (compareSemVer(v, t) < 0) return false;
      if (v.major !== t.major || v.minor !== t.minor) return false;
      continue;
    }

    const opMatch = /^(>=|<=|>|<|=)?(.+)$/.exec(clause);
    if (!opMatch) return false;
    const op = opMatch[1] ?? '=';
    const target = parseSemVer(opMatch[2] ?? '');
    if (!target.ok) return false;
    const cmp = compareSemVer(v, target.value);

    if (op === '=' && cmp !== 0) return false;
    if (op === '>=' && cmp < 0) return false;
    if (op === '<=' && cmp > 0) return false;
    if (op === '>' && cmp <= 0) return false;
    if (op === '<' && cmp >= 0) return false;
  }

  return true;
}

export function satisfiesRange(versionStr: string, rangeStr: string): boolean {
  const parsed = parseSemVer(versionStr);
  if (!parsed.ok) return false;
  const v = parsed.value;
  const trimmed = rangeStr.trim();
  if (trimmed === '*' || trimmed === '' || trimmed === 'latest') return true;

  const orGroups = trimmed.split(/\s*\|\|\s*/).filter(Boolean);
  if (orGroups.length === 0) return false;
  return orGroups.some((group) => satisfiesAndGroup(v, group));
}

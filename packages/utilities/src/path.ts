import type { Result } from '@valdevra/types';
import { err, ok } from './result.ts';

export function normalizePath(input: string): string {
  const posix = input.replace(/\\/g, '/').trim();
  const isAbsolute = posix.startsWith('/');
  const parts = posix.split('/');
  const stack: string[] = [];

  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!isAbsolute) {
        stack.push('..');
      }
      continue;
    }
    stack.push(part);
  }

  const joined = stack.join('/');
  if (isAbsolute) {
    return `/${joined}`;
  }
  return joined || '.';
}

export function resolveSafeRelativePath(
  root: string,
  targetPath: string,
): Result<string, string> {
  if (!root.trim()) {
    return err('Approved root path must be non-empty.');
  }
  if (!targetPath.trim()) {
    return err('Target path must be non-empty.');
  }
  if (root.includes('\0') || targetPath.includes('\0')) {
    return err('Null bytes are not permitted in paths.');
  }
  const posixTarget = targetPath.replace(/\\/g, '/').trim();
  if (posixTarget.startsWith('/') || /^[a-zA-Z]:/.test(posixTarget)) {
    return err(`Absolute paths are not permitted for project-relative access: "${targetPath}"`);
  }

  const normalizedRel = normalizePath(posixTarget);
  if (normalizedRel === '..' || normalizedRel.startsWith('../')) {
    return err(`Path traversal outside root is forbidden: "${targetPath}"`);
  }

  const normalizedRoot = normalizePath(root).replace(/\/+$/, '');
  if (normalizedRel === '.') {
    return ok(normalizedRoot || '/');
  }
  return ok(`${normalizedRoot}/${normalizedRel}`.replace(/\/+/g, '/'));
}

export function assertSafePath(root: string, targetPath: string): string {
  const resolved = resolveSafeRelativePath(root, targetPath);
  if (!resolved.ok) {
    throw new Error(resolved.error);
  }
  return resolved.value;
}

import fs from 'node:fs/promises';
import path from 'node:path';
import { createTimestamp, resolveSafeRelativePath } from '@valdevra/utilities';
import { OperationalError, ValidationError } from '@valdevra/core';
import {
  collectStreamBytes,
  toBytes,
  type StorageAdapter,
  type StorageObject,
  type StorageStat,
} from './storage.ts';

/**
 * Node.js-only disk StorageAdapter anchored to a single verified root directory.
 */
export class NodeStorageAdapter implements StorageAdapter {
  public readonly name = 'node-fs-storage';
  public readonly rootDir: string;

  constructor(rootDir: string) {
    if (!rootDir.trim()) {
      throw new ValidationError('NodeStorageAdapter rootDir must be non-empty.', {
        code: 'INVALID_STORAGE_ROOT',
      });
    }
    this.rootDir = path.resolve(rootDir);
  }

  public async put(
    key: string,
    data: Uint8Array | string,
    contentType = 'application/octet-stream',
  ): Promise<StorageStat> {
    const absPath = this.resolveDiskPath(key);
    await this.assertNoSymlinkEscape(absPath, key, { allowMissingTarget: true });
    await fs.mkdir(path.dirname(absPath), { recursive: true });
    await this.assertNoSymlinkEscape(absPath, key, { allowMissingTarget: true });
    const bytes = toBytes(data);
    await fs.writeFile(absPath, bytes);
    const stat = await fs.stat(absPath);
    return {
      key,
      byteLength: stat.size,
      contentType,
      updatedAt: stat.mtime.toISOString(),
    };
  }

  public async get(key: string): Promise<StorageObject | undefined> {
    const absPath = this.resolveDiskPath(key);
    await this.assertNoSymlinkEscape(absPath, key, { allowMissingTarget: false });
    try {
      const stat = await fs.stat(absPath);
      if (!stat.isFile()) return undefined;
      const buf = await fs.readFile(absPath);
      return {
        stat: {
          key,
          byteLength: stat.size,
          contentType: 'application/octet-stream',
          updatedAt: stat.mtime.toISOString(),
        },
        data: new Uint8Array(buf),
      };
    } catch {
      return undefined;
    }
  }

  public async exists(key: string): Promise<boolean> {
    const absPath = this.resolveDiskPath(key);
    await this.assertNoSymlinkEscape(absPath, key, { allowMissingTarget: false });
    try {
      const stat = await fs.stat(absPath);
      return stat.isFile();
    } catch {
      return false;
    }
  }

  public async delete(key: string): Promise<boolean> {
    const absPath = this.resolveDiskPath(key);
    await this.assertNoSymlinkEscape(absPath, key, { allowMissingTarget: false });
    try {
      await fs.unlink(absPath);
      return true;
    } catch {
      return false;
    }
  }

  public async copy(sourceKey: string, destinationKey: string): Promise<StorageStat> {
    const srcPath = this.resolveDiskPath(sourceKey);
    const dstPath = this.resolveDiskPath(destinationKey);
    await this.assertNoSymlinkEscape(srcPath, sourceKey, { allowMissingTarget: false });
    await this.assertNoSymlinkEscape(dstPath, destinationKey, { allowMissingTarget: true });
    if (!(await this.exists(sourceKey))) {
      throw new OperationalError(`Storage object "${sourceKey}" does not exist.`, {
        code: 'STORAGE_NOT_FOUND',
        metadata: { key: sourceKey },
      });
    }
    await fs.mkdir(path.dirname(dstPath), { recursive: true });
    await this.assertNoSymlinkEscape(dstPath, destinationKey, { allowMissingTarget: true });
    await fs.copyFile(srcPath, dstPath);
    const stat = await fs.stat(dstPath);
    return {
      key: destinationKey,
      byteLength: stat.size,
      contentType: 'application/octet-stream',
      updatedAt: stat.mtime.toISOString(),
    };
  }

  public async move(sourceKey: string, destinationKey: string): Promise<StorageStat> {
    const srcPath = this.resolveDiskPath(sourceKey);
    const dstPath = this.resolveDiskPath(destinationKey);
    await this.assertNoSymlinkEscape(srcPath, sourceKey, { allowMissingTarget: false });
    await this.assertNoSymlinkEscape(dstPath, destinationKey, { allowMissingTarget: true });
    if (!(await this.exists(sourceKey))) {
      throw new OperationalError(`Storage object "${sourceKey}" does not exist.`, {
        code: 'STORAGE_NOT_FOUND',
        metadata: { key: sourceKey },
      });
    }
    if (srcPath !== dstPath) {
      await fs.mkdir(path.dirname(dstPath), { recursive: true });
      await this.assertNoSymlinkEscape(dstPath, destinationKey, { allowMissingTarget: true });
      await fs.rename(srcPath, dstPath);
    }
    const stat = await fs.stat(dstPath);
    return {
      key: destinationKey,
      byteLength: stat.size,
      contentType: 'application/octet-stream',
      updatedAt: stat.mtime.toISOString(),
    };
  }

  public async list(prefix = ''): Promise<readonly StorageStat[]> {
    const results: StorageStat[] = [];
    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
        } else if (entry.isFile()) {
          const rel = path.relative(this.rootDir, full).replace(/\\/g, '/');
          if (!prefix || rel.startsWith(prefix)) {
            const stat = await fs.stat(full);
            results.push({
              key: rel,
              byteLength: stat.size,
              contentType: 'application/octet-stream',
              updatedAt: stat.mtime.toISOString() || createTimestamp(),
            });
          }
        }
      }
    };
    await walk(this.rootDir);
    return results.sort((a, b) => a.key.localeCompare(b.key));
  }

  public async stat(key: string): Promise<StorageStat | undefined> {
    const absPath = this.resolveDiskPath(key);
    await this.assertNoSymlinkEscape(absPath, key, { allowMissingTarget: false });
    try {
      const stat = await fs.stat(absPath);
      if (!stat.isFile()) return undefined;
      return {
        key,
        byteLength: stat.size,
        contentType: 'application/octet-stream',
        updatedAt: stat.mtime.toISOString(),
      };
    } catch {
      return undefined;
    }
  }

  public async openReadStream(key: string): Promise<ReadableStream<Uint8Array> | undefined> {
    const obj = await this.get(key);
    if (!obj) return undefined;
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(obj.data);
        controller.close();
      },
    });
  }

  public async writeStream(
    key: string,
    stream: ReadableStream<Uint8Array>,
    contentType = 'application/octet-stream',
  ): Promise<StorageStat> {
    const bytes = await collectStreamBytes(stream);
    return this.put(key, bytes, contentType);
  }

  private resolveDiskPath(key: string): string {
    const checked = resolveSafeRelativePath(this.rootDir, key);
    if (!checked.ok) {
      throw new ValidationError(checked.error, {
        code: 'INVALID_STORAGE_KEY',
        metadata: { key },
      });
    }
    const abs = path.resolve(checked.value);
    const rootPrefix = this.rootDir.endsWith(path.sep) ? this.rootDir : `${this.rootDir}${path.sep}`;
    if (abs === this.rootDir || !abs.startsWith(rootPrefix)) {
      throw new ValidationError(`Storage key must refer to a file inside the approved root: "${key}".`, {
        code: 'INVALID_STORAGE_KEY',
        metadata: { key },
      });
    }
    return abs;
  }

  private async assertNoSymlinkEscape(
    absPath: string,
    key: string,
    options: { readonly allowMissingTarget: boolean },
  ): Promise<void> {
    let realRoot: string;
    try {
      realRoot = await fs.realpath(this.rootDir);
    } catch {
      // Root directory does not exist yet; synchronous lexical boundary already enforced.
      return;
    }
    const realRootPrefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;

    // Inspect target if it exists (including dangling symlinks via lstat).
    let targetLstat;
    try {
      targetLstat = await fs.lstat(absPath);
    } catch {
      targetLstat = undefined;
    }

    if (targetLstat) {
      let realTarget: string;
      try {
        realTarget = await fs.realpath(absPath);
      } catch {
        throw new ValidationError(`Dangling symlink is not permitted at storage key "${key}".`, {
          code: 'SYMLINK_ESCAPE',
          metadata: { key },
        });
      }
      if (!realTarget.startsWith(realRootPrefix)) {
        throw new ValidationError(`Symlink escape outside approved storage root is forbidden: "${key}".`, {
          code: 'SYMLINK_ESCAPE',
          metadata: { key },
        });
      }
      return;
    }

    // Target does not exist; walk up to deepest existing parent and verify it stays within realRoot.
    let cursor = path.dirname(absPath);
    while (true) {
      try {
        const realParent = await fs.realpath(cursor);
        if (realParent !== realRoot && !realParent.startsWith(realRootPrefix)) {
          throw new ValidationError(`Symlink escape outside approved storage root is forbidden: "${key}".`, {
            code: 'SYMLINK_ESCAPE',
            metadata: { key },
          });
        }
        return;
      } catch (error) {
        if (error instanceof ValidationError) throw error;
        const parent = path.dirname(cursor);
        if (parent === cursor || !cursor.startsWith(this.rootDir)) {
          if (options.allowMissingTarget) return;
          return;
        }
        cursor = parent;
      }
    }
  }
}

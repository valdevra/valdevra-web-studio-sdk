import { createTimestamp, resolveSafeRelativePath } from '@valdevra/utilities';
import { OperationalError, ValidationError } from '@valdevra/core';
import {
  AuthorizationError,
  type AuthorizationEngine,
  type SecurityPrincipal,
} from '@valdevra/security';
import { fromBytes, type StorageAdapter, type StorageStat } from './storage.ts';

export interface ProjectFilesystemOptions {
  readonly projectId: string;
  readonly rootPath?: string;
  readonly storage: StorageAdapter;
  readonly authorization?: AuthorizationEngine;
  readonly defaultPrincipal?: SecurityPrincipal;
}

export interface FileAccessOptions {
  readonly principal?: SecurityPrincipal;
  readonly overwrite?: boolean;
}

export interface FileSearchMatch {
  readonly path: string;
  readonly byteLength: number;
  readonly updatedAt: string;
  readonly matchedIn: 'path' | 'content' | 'both';
}

export type FileWatchEventType = 'created' | 'updated' | 'deleted' | 'moved' | 'copied';

export interface FileWatchEvent {
  readonly type: FileWatchEventType;
  readonly path: string;
  readonly previousPath?: string;
  readonly projectId: string;
  readonly timestamp: string;
}

export type FileWatchListener = (event: FileWatchEvent) => void;

export interface FileWatchOptions {
  readonly prefix?: string;
}

interface WatchSubscription {
  readonly listener: FileWatchListener;
  readonly prefix: string | undefined;
}

export class ProjectFilesystem {
  public readonly projectId: string;
  public readonly rootPath: string;
  private readonly storage: StorageAdapter;
  private readonly authorization: AuthorizationEngine | undefined;
  private readonly defaultPrincipal: SecurityPrincipal | undefined;
  private readonly watchers = new Set<WatchSubscription>();

  constructor(options: ProjectFilesystemOptions) {
    this.projectId = options.projectId;
    this.rootPath = options.rootPath ?? `projects/${options.projectId}`;
    this.storage = options.storage;
    this.authorization = options.authorization;
    this.defaultPrincipal = options.defaultPrincipal;
  }

  public watch(listener: FileWatchListener, options: FileWatchOptions = {}): () => void {
    const cleanPrefix = options.prefix?.replace(/^\/+|\/+$/g, '');
    const entry: WatchSubscription = {
      listener,
      prefix: cleanPrefix || undefined,
    };
    this.watchers.add(entry);
    return () => {
      this.watchers.delete(entry);
    };
  }

  public resolvePath(relativePath: string): string {
    const resolved = resolveSafeRelativePath(this.rootPath, relativePath);
    if (!resolved.ok) {
      throw new ValidationError(resolved.error, {
        code: 'INVALID_PROJECT_PATH',
        metadata: { projectId: this.projectId, targetPath: relativePath },
      });
    }
    return resolved.value;
  }

  public async writeText(
    relativePath: string,
    content: string,
    options: FileAccessOptions = {},
  ): Promise<StorageStat> {
    const key = this.resolvePath(relativePath);
    const exists = await this.storage.exists(key);
    this.authorize(exists ? 'write' : 'create', relativePath, options.principal);
    if (exists && options.overwrite === false) {
      throw new OperationalError(`File already exists at "${relativePath}".`, {
        code: 'FILE_ALREADY_EXISTS',
        metadata: { projectId: this.projectId, path: relativePath },
      });
    }
    const stat = await this.storage.put(key, content, 'text/plain; charset=utf-8');
    this.emitWatch({
      type: exists ? 'updated' : 'created',
      path: this.toRelativePath(key),
    });
    return stat;
  }

  public async readText(
    relativePath: string,
    options: FileAccessOptions = {},
  ): Promise<string> {
    const key = this.resolvePath(relativePath);
    this.authorize('read', relativePath, options.principal);
    const obj = await this.storage.get(key);
    if (!obj) {
      throw new OperationalError(`File not found at "${relativePath}".`, {
        code: 'FILE_NOT_FOUND',
        metadata: { projectId: this.projectId, path: relativePath },
      });
    }
    return fromBytes(obj.data);
  }

  public async statFile(
    relativePath: string,
    options: FileAccessOptions = {},
  ): Promise<StorageStat | undefined> {
    const key = this.resolvePath(relativePath);
    this.authorize('read', relativePath, options.principal);
    return this.storage.stat(key);
  }

  public async exists(
    relativePath: string,
    options: FileAccessOptions = {},
  ): Promise<boolean> {
    const key = this.resolvePath(relativePath);
    this.authorize('read', relativePath, options.principal);
    return this.storage.exists(key);
  }

  public async createDirectory(
    relativePath: string,
    options: FileAccessOptions = {},
  ): Promise<StorageStat> {
    const clean = relativePath.replace(/^\/+|\/+$/g, '');
    const marker = clean ? `${clean}/.keep` : '.keep';
    const key = this.resolvePath(marker);
    this.authorize('create', clean || '.', options.principal);
    const stat = await this.storage.put(key, '', 'application/x-directory-marker');
    this.emitWatch({
      type: 'created',
      path: clean || '.',
    });
    return stat;
  }

  public async copyFile(
    sourceRelativePath: string,
    destinationRelativePath: string,
    options: FileAccessOptions = {},
  ): Promise<StorageStat> {
    const srcKey = this.resolvePath(sourceRelativePath);
    const dstKey = this.resolvePath(destinationRelativePath);
    this.authorize('read', sourceRelativePath, options.principal);
    const dstExists = await this.storage.exists(dstKey);
    this.authorize(dstExists ? 'write' : 'create', destinationRelativePath, options.principal);
    if (dstExists && options.overwrite === false) {
      throw new OperationalError(`Destination file already exists at "${destinationRelativePath}".`, {
        code: 'FILE_ALREADY_EXISTS',
        metadata: { projectId: this.projectId, path: destinationRelativePath },
      });
    }
    const stat = await this.storage.copy(srcKey, dstKey);
    this.emitWatch({
      type: 'copied',
      path: this.toRelativePath(dstKey),
      previousPath: this.toRelativePath(srcKey),
    });
    return stat;
  }

  public async moveFile(
    sourceRelativePath: string,
    destinationRelativePath: string,
    options: FileAccessOptions = {},
  ): Promise<StorageStat> {
    const srcKey = this.resolvePath(sourceRelativePath);
    const dstKey = this.resolvePath(destinationRelativePath);
    this.authorize('delete', sourceRelativePath, options.principal);
    const dstExists = await this.storage.exists(dstKey);
    this.authorize(dstExists ? 'write' : 'create', destinationRelativePath, options.principal);
    if (dstExists && options.overwrite === false) {
      throw new OperationalError(`Destination file already exists at "${destinationRelativePath}".`, {
        code: 'FILE_ALREADY_EXISTS',
        metadata: { projectId: this.projectId, path: destinationRelativePath },
      });
    }
    const stat = await this.storage.move(srcKey, dstKey);
    this.emitWatch({
      type: 'moved',
      path: this.toRelativePath(dstKey),
      previousPath: this.toRelativePath(srcKey),
    });
    return stat;
  }

  public async deleteFile(
    relativePath: string,
    options: FileAccessOptions = {},
  ): Promise<boolean> {
    const key = this.resolvePath(relativePath);
    this.authorize('delete', relativePath, options.principal);
    const deleted = await this.storage.delete(key);
    if (deleted) {
      this.emitWatch({
        type: 'deleted',
        path: this.toRelativePath(key),
      });
    }
    return deleted;
  }

  public async openReadStream(
    relativePath: string,
    options: FileAccessOptions = {},
  ): Promise<ReadableStream<Uint8Array> | undefined> {
    const key = this.resolvePath(relativePath);
    this.authorize('read', relativePath, options.principal);
    return this.storage.openReadStream(key);
  }

  public async writeStream(
    relativePath: string,
    stream: ReadableStream<Uint8Array>,
    options: FileAccessOptions & { readonly contentType?: string } = {},
  ): Promise<StorageStat> {
    const key = this.resolvePath(relativePath);
    const exists = await this.storage.exists(key);
    this.authorize(exists ? 'write' : 'create', relativePath, options.principal);
    if (exists && options.overwrite === false) {
      throw new OperationalError(`File already exists at "${relativePath}".`, {
        code: 'FILE_ALREADY_EXISTS',
        metadata: { projectId: this.projectId, path: relativePath },
      });
    }
    const stat = await this.storage.writeStream(
      key,
      stream,
      options.contentType ?? 'text/plain; charset=utf-8',
    );
    this.emitWatch({
      type: exists ? 'updated' : 'created',
      path: this.toRelativePath(key),
    });
    return stat;
  }

  public async listFiles(
    subDirectory = '',
    options: FileAccessOptions = {},
  ): Promise<readonly string[]> {
    const prefix = subDirectory
      ? `${this.resolvePath(subDirectory).replace(/\/+$/, '')}/`
      : `${this.rootPath.replace(/\/+$/, '')}/`;
    this.authorize('read', subDirectory || '.', options.principal);
    const stats = await this.storage.list(prefix);
    const rootPrefix = `${this.rootPath.replace(/\/+$/, '')}/`;
    return stats
      .map((s) => (s.key.startsWith(rootPrefix) ? s.key.slice(rootPrefix.length) : s.key))
      .filter((k) => !k.endsWith('/.keep') && k !== '.keep');
  }

  public async searchFiles(
    query: string,
    options: FileAccessOptions & { readonly searchContent?: boolean } = {},
  ): Promise<readonly FileSearchMatch[]> {
    const needle = query.trim().toLowerCase();
    if (!needle) {
      throw new ValidationError('File search query must be non-empty.', {
        code: 'INVALID_SEARCH_QUERY',
      });
    }
    const files = await this.listFiles('', options);
    const matches: FileSearchMatch[] = [];
    for (const file of files) {
      const stat = await this.storage.stat(this.resolvePath(file));
      if (!stat) continue;
      const pathMatch = file.toLowerCase().includes(needle);
      let contentMatch = false;
      if (options.searchContent) {
        const text = await this.readText(file, options);
        contentMatch = text.toLowerCase().includes(needle);
      }
      if (pathMatch || contentMatch) {
        matches.push({
          path: file,
          byteLength: stat.byteLength,
          updatedAt: stat.updatedAt,
          matchedIn: pathMatch && contentMatch ? 'both' : pathMatch ? 'path' : 'content',
        });
      }
    }
    return matches;
  }

  public async snapshotFiles(
    options: FileAccessOptions = {},
  ): Promise<Readonly<Record<string, string>>> {
    const files = await this.listFiles('', options);
    const result: Record<string, string> = {};
    for (const file of files) {
      const content = await this.readText(file, options);
      Object.defineProperty(result, file, {
        value: content,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return result;
  }

  private toRelativePath(storageKey: string): string {
    const rootPrefix = `${this.rootPath.replace(/\/+$/, '')}/`;
    return storageKey.startsWith(rootPrefix) ? storageKey.slice(rootPrefix.length) : storageKey;
  }

  private emitWatch(input: {
    readonly type: FileWatchEventType;
    readonly path: string;
    readonly previousPath?: string;
  }): void {
    if (this.watchers.size === 0) return;
    const event: FileWatchEvent = {
      type: input.type,
      path: input.path,
      ...(input.previousPath !== undefined ? { previousPath: input.previousPath } : {}),
      projectId: this.projectId,
      timestamp: createTimestamp(),
    };
    for (const sub of this.watchers) {
      if (sub.prefix) {
        const matchesPath = event.path === sub.prefix || event.path.startsWith(`${sub.prefix}/`);
        const matchesPrev =
          event.previousPath !== undefined &&
          (event.previousPath === sub.prefix || event.previousPath.startsWith(`${sub.prefix}/`));
        if (!matchesPath && !matchesPrev) continue;
      }
      try {
        sub.listener(event);
      } catch {
        // Isolate watcher exceptions so mutations cannot be aborted by listeners.
      }
    }
  }

  private authorize(
    action: 'read' | 'write' | 'create' | 'delete',
    resourceId: string,
    overridePrincipal?: SecurityPrincipal,
  ): void {
    if (!this.authorization) return;
    const principal = overridePrincipal ?? this.defaultPrincipal;
    if (!principal) {
      throw new AuthorizationError(
        `File access "${action}" requires a SecurityPrincipal when AuthorizationEngine is active.`,
        { projectId: this.projectId, resourceId },
      );
    }
    this.authorization.authorizeOrThrow({
      principal,
      scope: 'file',
      action,
      projectId: this.projectId,
      resourceId,
    });
  }
}

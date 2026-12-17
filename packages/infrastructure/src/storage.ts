import { createTimestamp } from '@valdevra/utilities';
import { OperationalError } from '@valdevra/core';

export interface StorageStat {
  readonly key: string;
  readonly byteLength: number;
  readonly contentType: string;
  readonly updatedAt: string;
}

export interface StorageObject {
  readonly stat: StorageStat;
  readonly data: Uint8Array;
}

export interface StorageAdapter {
  readonly name: string;
  put(key: string, data: Uint8Array | string, contentType?: string): Promise<StorageStat>;
  get(key: string): Promise<StorageObject | undefined>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<boolean>;
  copy(sourceKey: string, destinationKey: string): Promise<StorageStat>;
  move(sourceKey: string, destinationKey: string): Promise<StorageStat>;
  list(prefix?: string): Promise<readonly StorageStat[]>;
  stat(key: string): Promise<StorageStat | undefined>;
  openReadStream(key: string): Promise<ReadableStream<Uint8Array> | undefined>;
  writeStream(
    key: string,
    stream: ReadableStream<Uint8Array>,
    contentType?: string,
  ): Promise<StorageStat>;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function toBytes(input: Uint8Array | string): Uint8Array {
  return typeof input === 'string' ? encoder.encode(input) : new Uint8Array(input);
}

export function fromBytes(bytes: Uint8Array): string {
  return decoder.decode(bytes);
}

export async function collectStreamBytes(
  stream: ReadableStream<Uint8Array>,
  maxBytes?: number,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let totalLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalLength += value.byteLength;
        if (maxBytes !== undefined && totalLength > maxBytes) {
          await reader.cancel('Storage quota exceeded').catch(() => undefined);
          throw new OperationalError(
            `Storage quota exceeded while reading stream (${totalLength} > ${maxBytes} bytes).`,
            { code: 'STORAGE_QUOTA_EXCEEDED', metadata: { maxBytes } },
          );
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

export class InMemoryStorageAdapter implements StorageAdapter {
  public readonly name = 'in-memory-storage';
  private readonly store = new Map<string, { data: Uint8Array; stat: StorageStat }>();
  private readonly maxBytes: number | undefined;
  private totalBytes = 0;

  constructor(options: { readonly maxBytes?: number } = {}) {
    this.maxBytes = options.maxBytes;
  }

  public async put(
    key: string,
    data: Uint8Array | string,
    contentType = 'application/octet-stream',
  ): Promise<StorageStat> {
    const bytes = toBytes(data);
    const existing = this.store.get(key);
    const nextTotal = this.totalBytes - (existing?.data.byteLength ?? 0) + bytes.byteLength;
    if (this.maxBytes !== undefined && nextTotal > this.maxBytes) {
      throw new OperationalError(
        `Storage quota exceeded (${nextTotal} > ${this.maxBytes} bytes) for key "${key}".`,
        { code: 'STORAGE_QUOTA_EXCEEDED', metadata: { key, maxBytes: this.maxBytes } },
      );
    }

    const stat: StorageStat = {
      key,
      byteLength: bytes.byteLength,
      contentType,
      updatedAt: createTimestamp(),
    };
    this.store.set(key, { data: bytes, stat });
    this.totalBytes = nextTotal;
    return stat;
  }

  public async get(key: string): Promise<StorageObject | undefined> {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    return {
      stat: entry.stat,
      data: new Uint8Array(entry.data),
    };
  }

  public async exists(key: string): Promise<boolean> {
    return this.store.has(key);
  }

  public async delete(key: string): Promise<boolean> {
    const entry = this.store.get(key);
    if (!entry) return false;
    this.totalBytes -= entry.data.byteLength;
    return this.store.delete(key);
  }

  public async copy(sourceKey: string, destinationKey: string): Promise<StorageStat> {
    const entry = this.store.get(sourceKey);
    if (!entry) {
      throw new OperationalError(`Storage object "${sourceKey}" does not exist.`, {
        code: 'STORAGE_NOT_FOUND',
        metadata: { key: sourceKey },
      });
    }
    return this.put(destinationKey, new Uint8Array(entry.data), entry.stat.contentType);
  }

  public async move(sourceKey: string, destinationKey: string): Promise<StorageStat> {
    const source = this.store.get(sourceKey);
    if (!source) {
      throw new OperationalError(`Storage object "${sourceKey}" does not exist.`, {
        code: 'STORAGE_NOT_FOUND',
        metadata: { key: sourceKey },
      });
    }
    if (sourceKey === destinationKey) {
      return source.stat;
    }
    const existingDst = this.store.get(destinationKey);
    const nextStat: StorageStat = {
      key: destinationKey,
      byteLength: source.data.byteLength,
      contentType: source.stat.contentType,
      updatedAt: createTimestamp(),
    };
    this.store.delete(sourceKey);
    this.store.set(destinationKey, { data: source.data, stat: nextStat });
    this.totalBytes -= existingDst?.data.byteLength ?? 0;
    return nextStat;
  }

  public async list(prefix = ''): Promise<readonly StorageStat[]> {
    const items: StorageStat[] = [];
    for (const [key, entry] of this.store.entries()) {
      if (!prefix || key.startsWith(prefix)) {
        items.push(entry.stat);
      }
    }
    return items.sort((a, b) => a.key.localeCompare(b.key));
  }

  public async stat(key: string): Promise<StorageStat | undefined> {
    return this.store.get(key)?.stat;
  }

  public async openReadStream(key: string): Promise<ReadableStream<Uint8Array> | undefined> {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    const copy = new Uint8Array(entry.data);
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(copy);
        controller.close();
      },
    });
  }

  public async writeStream(
    key: string,
    stream: ReadableStream<Uint8Array>,
    contentType = 'application/octet-stream',
  ): Promise<StorageStat> {
    const existing = this.store.get(key);
    const remaining =
      this.maxBytes !== undefined
        ? Math.max(0, this.maxBytes - (this.totalBytes - (existing?.data.byteLength ?? 0)))
        : undefined;
    const bytes = await collectStreamBytes(stream, remaining);
    return this.put(key, bytes, contentType);
  }

  public getUsedBytes(): number {
    return this.totalBytes;
  }
}

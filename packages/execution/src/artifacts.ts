import { createId, createTimestamp, resolveSafeRelativePath } from '@valdevra/utilities';
import { OperationalError, ValidationError } from '@valdevra/core';
import type { StorageAdapter } from '@valdevra/infrastructure';

export type ArtifactKind = 'bundle' | 'sourcemap' | 'manifest' | 'container';

export interface ArtifactRecord {
  readonly id: string;
  readonly projectId: string;
  readonly version: string;
  readonly kind: ArtifactKind;
  readonly storageKey: string;
  readonly checksum: string;
  readonly byteLength: number;
  readonly createdAt: string;
}

export interface ArtifactVerificationResult {
  readonly artifactId: string;
  readonly valid: boolean;
  readonly expectedChecksum: string;
  readonly actualChecksum?: string;
  readonly reason?: string;
}

const textEncoder = new TextEncoder();

function assertSafeSegment(value: string, label: string): void {
  if (
    !value ||
    !value.trim() ||
    value === '.' ||
    value.includes('..') ||
    value.includes('/') ||
    value.includes('\\') ||
    value.includes('\0')
  ) {
    throw new ValidationError(
      `Artifact ${label} "${value}" must be a non-empty single path segment without separators or traversal.`,
      { code: 'INVALID_ARTIFACT_PATH', metadata: { field: label } },
    );
  }
}

/**
 * Computes a fast, non-cryptographic 32-bit FNV-1a digest for accidental
 * corruption detection and cache fingerprinting only. Do not rely on this
 * value for tamper-proof or cryptographic integrity verification.
 */
export function computeChecksum(bytes: Uint8Array): string {
  let hash = 2166136261;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i]!;
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export class ArtifactRegistry {
  private readonly records = new Map<string, ArtifactRecord>();
  private readonly storage: StorageAdapter;

  constructor(storage: StorageAdapter) {
    this.storage = storage;
  }

  public async publish(input: {
    readonly projectId: string;
    readonly version: string;
    readonly kind: ArtifactKind;
    readonly content: Uint8Array | string;
    readonly fileName?: string;
  }): Promise<ArtifactRecord> {
    assertSafeSegment(input.projectId, 'projectId');
    assertSafeSegment(input.version, 'version');
    const id = createId('art');
    const fileName = input.fileName ?? `${input.kind}-${input.version}.json`;
    assertSafeSegment(fileName, 'fileName');
    const relativeKey = `${input.projectId}/${input.version}/${id}-${fileName}`;
    const resolved = resolveSafeRelativePath('artifacts', relativeKey);
    if (!resolved.ok || resolved.value === 'artifacts') {
      throw new ValidationError(`Artifact storage path "${relativeKey}" is invalid.`, {
        code: 'INVALID_ARTIFACT_PATH',
      });
    }
    const storageKey = `artifacts/${relativeKey}`;
    const bytes =
      typeof input.content === 'string'
        ? textEncoder.encode(input.content)
        : input.content;

    const stat = await this.storage.put(storageKey, bytes, 'application/octet-stream');
    const record: ArtifactRecord = {
      id,
      projectId: input.projectId,
      version: input.version,
      kind: input.kind,
      storageKey,
      checksum: computeChecksum(bytes),
      byteLength: stat.byteLength,
      createdAt: createTimestamp(),
    };
    this.records.set(id, record);
    return record;
  }

  public get(id: string): ArtifactRecord | undefined {
    return this.records.get(id);
  }

  public listForProject(projectId: string): readonly ArtifactRecord[] {
    return [...this.records.values()].filter((r) => r.projectId === projectId);
  }

  public async retrieve(id: string): Promise<Uint8Array | undefined> {
    const record = this.records.get(id);
    if (!record) return undefined;
    const obj = await this.storage.get(record.storageKey);
    return obj?.data;
  }

  public async verify(id: string): Promise<ArtifactVerificationResult> {
    const record = this.records.get(id);
    if (!record) {
      throw new OperationalError(`Artifact "${id}" does not exist.`, {
        code: 'ARTIFACT_NOT_FOUND',
        metadata: { artifactId: id },
      });
    }
    const obj = await this.storage.get(record.storageKey);
    if (!obj) {
      return {
        artifactId: id,
        valid: false,
        expectedChecksum: record.checksum,
        reason: 'Backing storage object is missing.',
      };
    }
    const actualChecksum = computeChecksum(obj.data);
    const valid = actualChecksum === record.checksum;
    return {
      artifactId: id,
      valid,
      expectedChecksum: record.checksum,
      actualChecksum,
      ...(valid ? {} : { reason: 'Checksum mismatch detected on artifact payload.' }),
    };
  }

  public async delete(id: string): Promise<boolean> {
    const record = this.records.get(id);
    if (!record) return false;
    await this.storage.delete(record.storageKey);
    return this.records.delete(id);
  }

  public async prune(projectId: string, keepLatestCount: number): Promise<number> {
    const projectArtifacts = [...this.listForProject(projectId)].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
    if (keepLatestCount < 0 || projectArtifacts.length <= keepLatestCount) {
      return 0;
    }
    const toRemove = projectArtifacts.slice(keepLatestCount);
    let removed = 0;
    for (const art of toRemove) {
      if (await this.delete(art.id)) {
        removed++;
      }
    }
    return removed;
  }
}

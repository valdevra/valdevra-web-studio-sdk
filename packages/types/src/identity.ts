/**
 * Shared identity, timestamp, metadata, and resource reference contracts.
 */

export type Brand<TValue, TBrand extends string> = TValue & {
  readonly __brand: TBrand;
};

export type SdkId = Brand<string, 'SdkId'>;
export type ProjectId = Brand<string, 'ProjectId'>;
export type InstanceId = Brand<string, 'InstanceId'>;
export type CorrelationId = Brand<string, 'CorrelationId'>;
export type TimestampIso = Brand<string, 'TimestampIso'>;

export interface ResourceRef {
  readonly kind: string;
  readonly id: string;
  readonly namespace?: string;
  readonly version?: string;
}

export interface MetadataMap {
  readonly [key: string]: unknown;
}

export interface SemVer {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease?: readonly string[];
  readonly build?: readonly string[];
}

export type ImplementationStatus =
  | 'implemented'
  | 'partially_implemented'
  | 'experimental'
  | 'planned'
  | 'blocked'
  | 'unsupported';

export interface PackageDescriptor {
  readonly name: string;
  readonly version: string;
  readonly domain: string;
  readonly phase: number;
  readonly status: ImplementationStatus;
  readonly purpose: string;
  readonly dependencies: readonly string[];
  readonly exports: readonly string[];
}

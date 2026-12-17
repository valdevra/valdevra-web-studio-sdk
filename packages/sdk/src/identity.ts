export interface VwsIdentity {
  readonly fullName: 'Valdevra Web Studio SDK';
  readonly shortName: 'VWS';
  readonly identifier: 'vws';
  readonly packageName: '@valdevra/valdevra-web-studio-sdk';
  readonly documentationName: 'VWS Documentation';
  readonly sdkReference: 'VWS SDK';
  readonly version: string;
}

/**
 * Canonical project identity metadata for the Valdevra Web Studio SDK (VWS).
 */
export const VWS_IDENTITY: VwsIdentity = Object.freeze({
  fullName: 'Valdevra Web Studio SDK',
  shortName: 'VWS',
  identifier: 'vws',
  packageName: '@valdevra/valdevra-web-studio-sdk',
  documentationName: 'VWS Documentation',
  sdkReference: 'VWS SDK',
  version: '0.5.0',
});

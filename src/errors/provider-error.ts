/**
 * ACP metadata key used by providers to report a structured failure.
 */
export const ACP_PROVIDER_ERROR_WIRE_KEY = 'provider_error';

/**
 * ADK custom metadata key used after mapping a provider failure.
 */
export const ACP_PROVIDER_ERROR_METADATA_KEY = 'acp_provider_error';

/**
 * Provider failure categories standardized by the adapter.
 */
export type AcpProviderErrorKind =
  | 'quota_exceeded'
  | 'authentication_required'
  | 'payment_required'
  | 'rate_limited'
  | 'unavailable'
  | 'invalid_request'
  | 'unknown'
  | (string & {});

export interface AcpProviderErrorInit {
  readonly kind: AcpProviderErrorKind;
  readonly message?: string;
  readonly requestId?: string;
  readonly provider?: string;
  readonly retryable?: boolean;
}

/**
 * Provider-neutral failure carried through ACP metadata and ADK events.
 */
export class AcpProviderError extends Error {
  readonly kind: AcpProviderErrorKind;
  readonly providerMessage: string;
  readonly requestId: string;
  readonly provider: string;
  readonly retryable: boolean | undefined;

  constructor(init: AcpProviderErrorInit) {
    const kind = normalizeText(init.kind) || 'unknown';
    const providerMessage = normalizeText(init.message);
    super(
      providerMessage === ''
        ? `provider error ${kind}`
        : `provider error ${kind}: ${providerMessage}`,
    );
    this.name = 'AcpProviderError';
    this.kind = kind;
    this.providerMessage = providerMessage;
    this.requestId = normalizeText(init.requestId);
    this.provider = normalizeText(init.provider);
    this.retryable = init.retryable;
  }

  /**
   * Returns the normalized, JSON-serializable metadata representation.
   */
  toMetadata(): Record<string, unknown> {
    return {
      kind: this.kind,
      ...(this.providerMessage === '' ? {} : {message: this.providerMessage}),
      ...(this.requestId === '' ? {} : {request_id: this.requestId}),
      ...(this.provider === '' ? {} : {provider: this.provider}),
      ...(this.retryable === undefined ? {} : {retryable: this.retryable}),
    };
  }
}

/**
 * Extracts a provider error from JSON-RPC error data or ACP `_meta`.
 */
export function providerErrorFromWireData(
  data: unknown,
): AcpProviderError | undefined {
  if (isRecord(data) && Object.hasOwn(data, ACP_PROVIDER_ERROR_WIRE_KEY)) {
    return providerErrorFromValue(data[ACP_PROVIDER_ERROR_WIRE_KEY]);
  }
  return providerErrorFromValue(data);
}

/**
 * Extracts a provider error from ACP metadata.
 */
export function providerErrorFromMetadata(
  metadata: Readonly<Record<string, unknown>> | null | undefined,
): AcpProviderError | undefined {
  return metadata ? providerErrorFromWireData(metadata) : undefined;
}

/**
 * Extracts a provider error already mapped into ADK custom metadata.
 */
export function providerErrorFromAdkMetadata(
  metadata: Readonly<Record<string, unknown>> | null | undefined,
): AcpProviderError | undefined {
  if (!metadata || !Object.hasOwn(metadata, ACP_PROVIDER_ERROR_METADATA_KEY)) {
    return undefined;
  }
  return providerErrorFromValue(metadata[ACP_PROVIDER_ERROR_METADATA_KEY]);
}

function providerErrorFromValue(value: unknown): AcpProviderError | undefined {
  if (value instanceof AcpProviderError) {
    return new AcpProviderError({
      kind: value.kind,
      ...(value.providerMessage === '' ? {} : {message: value.providerMessage}),
      ...(value.requestId === '' ? {} : {requestId: value.requestId}),
      ...(value.provider === '' ? {} : {provider: value.provider}),
      ...(value.retryable === undefined ? {} : {retryable: value.retryable}),
    });
  }
  if (!isRecord(value)) {
    return undefined;
  }
  const kind = stringValue(value.kind).trim();
  if (kind === '') {
    return undefined;
  }
  const retryable =
    typeof value.retryable === 'boolean' ? value.retryable : undefined;
  return new AcpProviderError({
    kind,
    ...(stringValue(value.message).trim() === ''
      ? {}
      : {message: stringValue(value.message)}),
    ...(stringValue(value.request_id).trim() === ''
      ? {}
      : {requestId: stringValue(value.request_id)}),
    ...(stringValue(value.provider).trim() === ''
      ? {}
      : {provider: stringValue(value.provider)}),
    ...(retryable === undefined ? {} : {retryable}),
  });
}

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

import {describe, expect, it} from 'vitest';

import {
  ACP_PROVIDER_ERROR_METADATA_KEY,
  ACP_PROVIDER_ERROR_WIRE_KEY,
  AcpProviderError,
  providerErrorFromAdkMetadata,
  providerErrorFromMetadata,
  providerErrorFromWireData,
} from '../src/errors/provider-error.js';

describe('AcpProviderError', () => {
  it('normalizes its fields and serializes wire-shaped metadata', () => {
    const error = new AcpProviderError({
      kind: ' rate_limited ',
      message: ' wait ',
      requestId: ' req-1 ',
      provider: ' gemini ',
      retryable: true,
    });

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('AcpProviderError');
    expect(error.message).toBe('provider error rate_limited: wait');
    expect(error.providerMessage).toBe('wait');
    expect(error.toMetadata()).toEqual({
      kind: 'rate_limited',
      message: 'wait',
      request_id: 'req-1',
      provider: 'gemini',
      retryable: true,
    });
  });

  it('defaults an empty kind and omits empty optional metadata', () => {
    const error = new AcpProviderError({kind: ''});

    expect(error.kind).toBe('unknown');
    expect(error.message).toBe('provider error unknown');
    expect(error.toMetadata()).toEqual({kind: 'unknown'});
  });
});

describe('provider error parsing', () => {
  it('extracts a nested ACP wire error', () => {
    expect(
      providerErrorFromWireData({
        [ACP_PROVIDER_ERROR_WIRE_KEY]: {
          kind: 'quota_exceeded',
          message: ' quota exhausted ',
          request_id: ' req-2 ',
          provider: ' vertex ',
          retryable: false,
        },
      }),
    ).toMatchObject({
      kind: 'quota_exceeded',
      providerMessage: 'quota exhausted',
      requestId: 'req-2',
      provider: 'vertex',
      retryable: false,
    });
  });

  it('accepts the provider error object directly', () => {
    expect(
      providerErrorFromWireData({
        kind: 'custom_failure',
        message: 'failed',
      }),
    ).toMatchObject({
      kind: 'custom_failure',
      providerMessage: 'failed',
    });
  });

  it('clones an existing provider error', () => {
    const original = new AcpProviderError({
      kind: 'unavailable',
      message: 'down',
      retryable: true,
    });
    const parsed = providerErrorFromWireData(original);

    expect(parsed).not.toBe(original);
    expect(parsed?.toMetadata()).toEqual(original.toMetadata());
  });

  it('extracts ACP and ADK metadata from their distinct keys', () => {
    expect(
      providerErrorFromMetadata({
        [ACP_PROVIDER_ERROR_WIRE_KEY]: {kind: 'payment_required'},
      })?.kind,
    ).toBe('payment_required');
    expect(
      providerErrorFromAdkMetadata({
        [ACP_PROVIDER_ERROR_METADATA_KEY]: {
          kind: 'authentication_required',
        },
      })?.kind,
    ).toBe('authentication_required');
  });

  it.each([
    undefined,
    null,
    'failure',
    {},
    {kind: ''},
    {[ACP_PROVIDER_ERROR_WIRE_KEY]: {message: 'missing kind'}},
  ])('rejects malformed provider error data %#', (value) => {
    expect(providerErrorFromWireData(value)).toBeUndefined();
  });

  it('ignores invalid optional values', () => {
    const parsed = providerErrorFromWireData({
      kind: 'invalid_request',
      message: 123,
      request_id: false,
      provider: {},
      retryable: 'yes',
    });

    expect(parsed?.toMetadata()).toEqual({kind: 'invalid_request'});
  });

  it('returns undefined for absent metadata keys', () => {
    expect(providerErrorFromMetadata(undefined)).toBeUndefined();
    expect(providerErrorFromMetadata(null)).toBeUndefined();
    expect(providerErrorFromAdkMetadata(undefined)).toBeUndefined();
    expect(providerErrorFromAdkMetadata({other: {}})).toBeUndefined();
  });
});

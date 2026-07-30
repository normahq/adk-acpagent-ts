import type * as acp from '@agentclientprotocol/sdk';
import type {ReadonlyContext} from '@google/adk';
import {describe, expect, it, vi} from 'vitest';

import {
  protocolPermissionHandler,
  type PermissionRequest,
} from '../src/permission.js';

function protocolRequest(): acp.RequestPermissionRequest {
  return {
    sessionId: 'session-1',
    toolCall: {
      toolCallId: 'tool-1',
      title: ' Edit files ',
      kind: 'edit',
      rawInput: {path: 'src/index.ts'},
      locations: [
        {path: ' /repo/src/index.ts ', line: 3},
        {path: '/repo/src/new.ts'},
      ],
      content: [
        {
          type: 'content',
          content: {type: 'text', text: ' explanation '},
        },
        {
          type: 'content',
          content: {type: 'image', data: 'aW1hZ2U=', mimeType: 'image/png'},
        },
        {
          type: 'diff',
          path: ' /repo/src/index.ts ',
          oldText: 'old',
          newText: 'new',
        },
        {
          type: 'diff',
          path: '/repo/src/new.ts',
          oldText: null,
          newText: 'created',
        },
        {type: 'terminal', terminalId: ' terminal-1 '},
      ],
    },
    options: [
      {optionId: 'allow_once', name: ' Allow once ', kind: 'allow_once'},
      {optionId: 'reject_once', name: ' Reject ', kind: 'reject_once'},
    ],
  };
}

const context = {marker: 'context'} as unknown as ReadonlyContext;

describe('protocolPermissionHandler', () => {
  it('maps transport-neutral request data and accepts an offered option', async () => {
    let seen: PermissionRequest | undefined;
    const handler = protocolPermissionHandler(
      (receivedContext, request, signal) => {
        expect(receivedContext).toBe(context);
        expect(signal.aborted).toBe(false);
        seen = request;
        return {outcome: 'selected', optionId: ' allow_once '};
      },
    );

    await expect(
      handler?.(protocolRequest(), context, new AbortController().signal),
    ).resolves.toEqual({
      outcome: {outcome: 'selected', optionId: 'allow_once'},
    });
    expect(seen).toEqual({
      toolCall: {
        id: 'tool-1',
        title: 'Edit files',
        kind: 'edit',
        rawInput: {path: 'src/index.ts'},
        locations: [
          {path: '/repo/src/index.ts', line: 3},
          {path: '/repo/src/new.ts'},
        ],
        content: [
          {kind: 'text', text: 'explanation'},
          {
            kind: 'diff',
            path: '/repo/src/index.ts',
            oldText: 'old',
            newText: 'new',
          },
          {
            kind: 'diff',
            path: '/repo/src/new.ts',
            oldText: null,
            newText: 'created',
          },
          {kind: 'terminal', terminalId: 'terminal-1'},
        ],
      },
      options: [
        {id: 'allow_once', name: 'Allow once', kind: 'allow_once'},
        {id: 'reject_once', name: 'Reject', kind: 'reject_once'},
      ],
    });
  });

  it.each([
    {outcome: 'cancelled'} as const,
    {outcome: 'selected', optionId: ''} as const,
    {outcome: 'selected', optionId: 'not-offered'} as const,
  ])('cancels invalid or explicit decisions %#', async (decision) => {
    const handler = protocolPermissionHandler(() => decision);

    await expect(
      handler?.(protocolRequest(), context, new AbortController().signal),
    ).resolves.toEqual({outcome: {outcome: 'cancelled'}});
  });

  it('cancels when no active ADK context is associated', async () => {
    const callback = vi.fn(() => ({
      outcome: 'selected' as const,
      optionId: 'allow_once',
    }));
    const handler = protocolPermissionHandler(callback);

    await expect(
      handler?.(protocolRequest(), undefined, new AbortController().signal),
    ).resolves.toEqual({outcome: {outcome: 'cancelled'}});
    expect(callback).not.toHaveBeenCalled();
  });

  it('returns no protocol adapter when no public handler is configured', () => {
    expect(protocolPermissionHandler(undefined)).toBeUndefined();
  });

  it('handles absent optional tool fields', async () => {
    let seen: PermissionRequest | undefined;
    const handler = protocolPermissionHandler((_context, request) => {
      seen = request;
      return {outcome: 'cancelled'};
    });
    const request = protocolRequest();
    request.toolCall = {
      toolCallId: 'tool-2',
      title: null,
      kind: null,
      locations: null,
      content: null,
    };

    await handler?.(request, context, new AbortController().signal);

    expect(seen?.toolCall).toEqual({
      id: 'tool-2',
      title: '',
      kind: '',
      locations: [],
      content: [],
    });
  });
});

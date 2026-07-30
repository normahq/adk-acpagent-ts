import type * as acp from '@agentclientprotocol/sdk';
import {describe, expect, it, vi} from 'vitest';

import {
  ACP_MESSAGE_ID_METADATA_KEY,
  ACP_TOOL_CALL_NAME,
  ACP_TOOL_CALL_UPDATE_NAME,
  createAcpCompletionEvent,
  mapAcpSessionUpdate,
  mapAcpStopReason,
  mapAcpUsage,
  terminalErrorFromPromptMetadata,
} from '../src/events.js';
import {ACP_PROVIDER_ERROR_METADATA_KEY} from '../src/errors/provider-error.js';
import type {DiagnosticLogger} from '../src/logging.js';
import {ACP_PLAN_STATE_KEY, ACP_SESSION_STATE_KEY} from '../src/session.js';

function notification(
  update: Record<string, unknown>,
  sessionId = 'session-1',
): acp.SessionNotification {
  return {sessionId, update} as unknown as acp.SessionNotification;
}

function map(
  update: Record<string, unknown>,
  logger?: DiagnosticLogger,
  sessionId?: string,
) {
  return mapAcpSessionUpdate({
    invocationId: 'invocation-1',
    author: 'coding_agent',
    notification: notification(update, sessionId),
    ...(logger ? {logger} : {}),
  });
}

describe('ACP message event mapping', () => {
  it('maps user text as a partial user event', () => {
    const event = map({
      sessionUpdate: 'user_message_chunk',
      content: {type: 'text', text: 'hello'},
    });

    expect(event).toMatchObject({
      invocationId: 'invocation-1',
      author: 'user',
      partial: true,
      content: {role: 'user', parts: [{text: 'hello'}]},
    });
  });

  it('maps agent text, typed message ID, and provider errors', () => {
    const event = map({
      sessionUpdate: 'agent_message_chunk',
      content: {type: 'text', text: 'retry later'},
      messageId: 'typed-message',
      _meta: {
        messageId: 'metadata-message',
        provider_error: {
          kind: 'rate_limited',
          message: 'slow down',
          retryable: true,
        },
      },
    });

    expect(event).toMatchObject({
      author: 'coding_agent',
      partial: true,
      content: {role: 'model', parts: [{text: 'retry later'}]},
      errorCode: 'acp_provider_error:rate_limited',
      errorMessage: 'provider error rate_limited: slow down',
      customMetadata: {
        [ACP_MESSAGE_ID_METADATA_KEY]: 'typed-message',
        [ACP_PROVIDER_ERROR_METADATA_KEY]: {
          kind: 'rate_limited',
          message: 'slow down',
          retryable: true,
        },
      },
    });
  });

  it('falls back to a metadata message ID and marks thoughts', () => {
    const message = map({
      sessionUpdate: 'agent_message_chunk',
      content: {type: 'text', text: 'answer'},
      _meta: {messageId: 'metadata-message'},
    });
    const thought = map({
      sessionUpdate: 'agent_thought_chunk',
      content: {type: 'text', text: 'reasoning'},
    });

    expect(message?.customMetadata).toEqual({
      [ACP_MESSAGE_ID_METADATA_KEY]: 'metadata-message',
    });
    expect(thought?.content).toEqual({
      role: 'model',
      parts: [{text: 'reasoning', thought: true}],
    });
  });

  it.each([
    [
      {type: 'image', data: 'aW1hZ2U=', mimeType: 'image/png'},
      {inlineData: {data: 'aW1hZ2U=', mimeType: 'image/png'}},
    ],
    [
      {type: 'image', data: '', mimeType: '', uri: 'file:///tmp/image.jpg'},
      {
        fileData: {
          fileUri: 'file:///tmp/image.jpg',
          mimeType: 'image/jpeg',
        },
      },
    ],
    [
      {type: 'audio', data: 'YXVkaW8=', mimeType: ''},
      {inlineData: {data: 'YXVkaW8=', mimeType: 'audio/wav'}},
    ],
    [
      {type: 'resource_link', name: 'report', uri: 'file:///tmp/report.pdf'},
      {
        fileData: {
          fileUri: 'file:///tmp/report.pdf',
          mimeType: 'application/octet-stream',
        },
      },
    ],
    [
      {
        type: 'resource',
        resource: {text: 'embedded', uri: 'file:///tmp/a.txt'},
      },
      {text: 'embedded'},
    ],
    [
      {
        type: 'resource',
        resource: {
          blob: 'YmxvYg==',
          mimeType: 'application/custom',
          uri: 'file:///tmp/a.bin',
        },
      },
      {
        inlineData: {data: 'YmxvYg==', mimeType: 'application/custom'},
      },
    ],
  ])('maps supported ACP content %#', (content, expectedPart) => {
    const event = map({
      sessionUpdate: 'agent_message_chunk',
      content,
    });

    expect(event?.content?.parts).toEqual([expectedPart]);
  });
});

describe('ACP tool event mapping', () => {
  it('maps a pending tool call as a long-running function call', () => {
    const event = map({
      sessionUpdate: 'tool_call',
      toolCallId: 'tool-1',
      title: 'Read package.json',
      name: 'read_file',
      kind: 'read',
      status: 'pending',
      content: [{type: 'content', content: {type: 'text', text: 'opening'}}],
      locations: [{path: '/repo/package.json', line: 1}],
      rawInput: {path: 'package.json'},
      rawOutput: null,
    });

    expect(event).toMatchObject({
      content: {
        role: 'model',
        parts: [
          {
            functionCall: {
              id: 'tool-1',
              name: ACP_TOOL_CALL_NAME,
              args: {
                kind: 'read',
                status: 'pending',
                title: 'Read package.json',
                name: 'read_file',
                locations: [{path: '/repo/package.json', line: 1}],
                rawInput: {path: 'package.json'},
                rawOutput: null,
              },
            },
          },
        ],
      },
      longRunningToolIds: ['tool-1'],
    });
  });

  it('maps tool updates and only flags active statuses', () => {
    const active = map({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tool-1',
      status: 'in_progress',
      title: 'Reading',
      rawOutput: {percent: 50},
    });
    const completed = map({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tool-1',
      status: 'completed',
      rawOutput: {text: 'done'},
    });

    expect(active).toMatchObject({
      longRunningToolIds: ['tool-1'],
      content: {
        parts: [
          {
            functionResponse: {
              id: 'tool-1',
              name: ACP_TOOL_CALL_UPDATE_NAME,
              response: {
                status: 'in_progress',
                title: 'Reading',
                rawOutput: {percent: 50},
              },
            },
          },
        ],
      },
    });
    expect(completed?.longRunningToolIds).toEqual([]);
  });
});

describe('ACP state and usage mapping', () => {
  it('maps legacy plan entries to partial ADK state', () => {
    const event = map({
      sessionUpdate: 'plan',
      entries: [
        {content: 'Inspect', status: 'completed', priority: 'high'},
        {content: 'Implement', status: 'in_progress', priority: 'medium'},
      ],
    });

    expect(event).toMatchObject({
      partial: true,
      actions: {
        stateDelta: {
          [ACP_PLAN_STATE_KEY]: {
            entries: [
              {content: 'Inspect', status: 'completed', priority: 'high'},
              {
                content: 'Implement',
                status: 'in_progress',
                priority: 'medium',
              },
            ],
          },
        },
      },
    });
  });

  it.each([
    [
      {
        sessionUpdate: 'plan_update',
        plan: {
          type: 'items',
          planId: 'plan-1',
          entries: [{content: 'Ship', status: 'pending', priority: 'low'}],
        },
      },
      {
        plan_id: 'plan-1',
        type: 'items',
        entries: [{content: 'Ship', status: 'pending', priority: 'low'}],
      },
    ],
    [
      {
        sessionUpdate: 'plan_update',
        plan: {
          type: 'file',
          planId: 'plan-2',
          uri: 'file:///tmp/plan.md',
        },
      },
      {plan_id: 'plan-2', type: 'file', uri: 'file:///tmp/plan.md'},
    ],
    [
      {
        sessionUpdate: 'plan_update',
        plan: {type: 'markdown', planId: 'plan-3', content: '# Plan'},
      },
      {plan_id: 'plan-3', type: 'markdown', content: '# Plan'},
    ],
    [
      {sessionUpdate: 'plan_removed', planId: 'plan-4'},
      {plan_id: 'plan-4', removed: true},
    ],
  ])('maps current ACP plan variants %#', (update, expected) => {
    expect(map(update)?.actions.stateDelta).toEqual({
      [ACP_PLAN_STATE_KEY]: expected,
    });
  });

  it('maps current mode and select/boolean config values', () => {
    const mode = map({
      sessionUpdate: 'current_mode_update',
      currentModeId: 'code',
    });
    const config = map({
      sessionUpdate: 'config_option_update',
      configOptions: [
        {
          type: 'select',
          id: 'model',
          name: 'Model',
          currentValue: 'gemini-2.5-pro',
        },
        {
          type: 'boolean',
          id: 'thinking',
          name: 'Thinking',
          currentValue: true,
        },
        {type: 'select', id: '', currentValue: 'ignored'},
        {type: 'select', id: 'empty', currentValue: ''},
        {type: 'boolean', id: 'invalid', currentValue: 'true'},
        null,
      ],
    });

    expect(mode?.actions.stateDelta).toEqual({
      [ACP_SESSION_STATE_KEY]: {
        session_id: 'session-1',
        config_values: [{id: 'mode', value: 'code'}],
      },
    });
    expect(config?.actions.stateDelta).toEqual({
      [ACP_SESSION_STATE_KEY]: {
        session_id: 'session-1',
        config_values: [
          {id: 'model', value: 'gemini-2.5-pro'},
          {id: 'thinking', type: 'boolean', value: true},
        ],
      },
    });
  });

  it('maps stable session context usage and legacy token usage', () => {
    expect(
      map({sessionUpdate: 'usage_update', size: 128_000, used: 2_000})
        ?.usageMetadata,
    ).toEqual({promptTokenCount: 128_000, totalTokenCount: 2_000});
    expect(
      map({
        sessionUpdate: 'usage_update',
        inputTokens: 10,
        outputTokens: 4,
        totalTokens: 14,
        cachedReadTokens: 3,
      })?.usageMetadata,
    ).toEqual({
      promptTokenCount: 10,
      candidatesTokenCount: 4,
      totalTokenCount: 14,
      cachedContentTokenCount: 3,
    });
  });
});

describe('completion mapping', () => {
  it.each([
    ['end_turn', 'STOP'],
    ['max_tokens', 'MAX_TOKENS'],
    ['refusal', 'PROHIBITED_CONTENT'],
    ['cancelled', 'OTHER'],
    ['max_turn_requests', 'OTHER'],
    ['future_reason', 'FINISH_REASON_UNSPECIFIED'],
  ])('maps stop reason %s', (reason, expected) => {
    expect(mapAcpStopReason(reason)).toBe(expected);
  });

  it('maps ACP prompt usage including cache and thoughts', () => {
    expect(
      mapAcpUsage({
        inputTokens: 12,
        outputTokens: 5,
        totalTokens: 20,
        cachedReadTokens: 4,
        thoughtTokens: 3,
      }),
    ).toEqual({
      promptTokenCount: 12,
      candidatesTokenCount: 5,
      totalTokenCount: 20,
      cachedContentTokenCount: 4,
      thoughtsTokenCount: 3,
    });
    expect(mapAcpUsage(undefined)).toBeUndefined();
    expect(mapAcpUsage(null)).toBeUndefined();
  });

  it('creates a final event with content, state, usage, and provider metadata', () => {
    const event = createAcpCompletionEvent({
      invocationId: 'invocation-2',
      author: 'coding_agent',
      response: {
        stopReason: 'end_turn',
        usage: {inputTokens: 3, outputTokens: 2, totalTokens: 5},
        _meta: {
          provider_error: {
            kind: 'unavailable',
            message: 'temporary outage',
          },
        },
      },
      content: {role: 'model', parts: [{text: 'partial answer'}]},
      stateDelta: {answer: 'partial answer'},
    });

    expect(event).toMatchObject({
      invocationId: 'invocation-2',
      author: 'coding_agent',
      turnComplete: true,
      finishReason: 'STOP',
      usageMetadata: {
        promptTokenCount: 3,
        candidatesTokenCount: 2,
        totalTokenCount: 5,
      },
      actions: {stateDelta: {answer: 'partial answer'}},
      errorCode: 'acp_provider_error:unavailable',
    });
  });

  it('uses an explicit terminal error when there is no visible reply', () => {
    const event = createAcpCompletionEvent({
      invocationId: 'invocation-3',
      author: 'coding_agent',
      response: {stopReason: 'cancelled'},
      content: {role: 'model', parts: [{text: 'thinking', thought: true}]},
      terminalError: {code: 'quota_exceeded', message: 'quota exhausted'},
    });

    expect(event).toMatchObject({
      errorCode: 'quota_exceeded',
      errorMessage: 'quota exhausted',
      finishReason: 'OTHER',
    });
  });

  it('falls back to terminal error metadata in the prompt response', () => {
    const event = createAcpCompletionEvent({
      invocationId: 'invocation-4',
      author: 'coding_agent',
      response: {
        stopReason: 'end_turn',
        _meta: {
          error: {
            additionalDetails: 'billing required',
            codexErrorInfo: {payment_required: {}},
          },
        },
      },
    });

    expect(event).toMatchObject({
      errorCode: 'payment_required',
      errorMessage: 'billing required',
    });
  });

  it.each([
    [
      {error: {message: 'failed', code: 'CODE'}},
      {code: 'CODE', message: 'failed'},
    ],
    [
      {error: {message: 'failed', kind: 'kind'}},
      {code: 'kind', message: 'failed'},
    ],
    [{error: {message: 'failed', type: 42}}, {code: '42', message: 'failed'}],
    [
      {error: {message: 'failed', codexErrorInfo: true}},
      {code: 'true', message: 'failed'},
    ],
    [
      {error: {message: 'failed', codexErrorInfo: {a: {}, b: {}}}},
      {code: 'provider_error', message: 'failed'},
    ],
  ])('parses terminal prompt metadata %#', (metadata, expected) => {
    expect(terminalErrorFromPromptMetadata(metadata)).toEqual(expected);
  });
});

describe('unsupported and malformed updates', () => {
  it.each([
    {},
    {sessionUpdate: 42},
    {sessionUpdate: 'agent_message_chunk', content: {type: 'text', text: ''}},
    {
      sessionUpdate: 'agent_message_chunk',
      content: {type: 'image', data: 'not-base64'},
    },
    {
      sessionUpdate: 'agent_message_chunk',
      content: {type: 'audio', data: '', uri: 'file:///ignored'},
    },
    {
      sessionUpdate: 'agent_message_chunk',
      content: {type: 'resource_link', uri: ''},
    },
    {
      sessionUpdate: 'agent_message_chunk',
      content: {type: 'resource', resource: {}},
    },
    {sessionUpdate: 'tool_call', toolCallId: '', title: ''},
    {sessionUpdate: 'tool_call_update', toolCallId: ''},
    {sessionUpdate: 'plan', entries: []},
    {sessionUpdate: 'plan_update', plan: null},
    {sessionUpdate: 'plan_update', plan: {type: 'file', planId: ''}},
    {
      sessionUpdate: 'plan_update',
      plan: {type: 'items', planId: 'p', entries: [{}]},
    },
    {
      sessionUpdate: 'plan_update',
      plan: {type: 'file', planId: 'p', uri: ''},
    },
    {
      sessionUpdate: 'plan_update',
      plan: {type: 'markdown', planId: 'p', content: 1},
    },
    {sessionUpdate: 'plan_update', plan: {type: 'future', planId: 'p'}},
    {sessionUpdate: 'plan_removed', planId: ''},
    {sessionUpdate: 'current_mode_update', currentModeId: ''},
    {sessionUpdate: 'config_option_update', configOptions: []},
    {sessionUpdate: 'usage_update', size: 0, used: 0},
    {sessionUpdate: 'usage_update'},
    {sessionUpdate: 'available_commands_update', secret: 'do not log'},
    {sessionUpdate: 'session_info_update', title: 'do not log'},
    {sessionUpdate: 'future_update', payload: 'do not log'},
  ])('ignores malformed or extensible update %#', (update) => {
    expect(map(update)).toBeUndefined();
  });

  it('logs only the update shape and reason', () => {
    const logger = vi.fn<DiagnosticLogger>();
    map(
      {
        sessionUpdate: 'future_update',
        secret: 'sensitive prompt data',
      },
      logger,
    );

    expect(logger).toHaveBeenCalledWith({
      level: 'debug',
      component: 'acp.events',
      message: 'ignored ACP session update',
      data: {updateKind: 'future_update', reason: 'unsupported update'},
    });
    expect(JSON.stringify(logger.mock.calls)).not.toContain('sensitive');
  });

  it('rejects unusable state updates when the session ID is empty', () => {
    expect(
      map(
        {sessionUpdate: 'current_mode_update', currentModeId: 'code'},
        undefined,
        '',
      ),
    ).toBeUndefined();
    expect(
      map(
        {sessionUpdate: 'config_option_update', configOptions: []},
        undefined,
        '',
      ),
    ).toBeUndefined();
  });

  it('rejects absent or empty terminal metadata errors', () => {
    expect(terminalErrorFromPromptMetadata(undefined)).toBeUndefined();
    expect(terminalErrorFromPromptMetadata({error: 'failed'})).toBeUndefined();
    expect(
      terminalErrorFromPromptMetadata({error: {message: ''}}),
    ).toBeUndefined();
  });
});

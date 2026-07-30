import type * as acp from '@agentclientprotocol/sdk';
import type {ReadonlyContext} from '@google/adk';

import type {ProtocolPermissionHandler} from './client.js';

export type PermissionOptionKind =
  'allow_once' | 'allow_always' | 'reject_once' | 'reject_always';

export interface PermissionOption {
  readonly id: string;
  readonly name: string;
  readonly kind: PermissionOptionKind;
}

export interface PermissionLocation {
  readonly path: string;
  readonly line?: number;
}

export type PermissionContent =
  | {
      readonly kind: 'text';
      readonly text: string;
    }
  | {
      readonly kind: 'diff';
      readonly path: string;
      readonly oldText?: string | null;
      readonly newText: string;
    }
  | {
      readonly kind: 'terminal';
      readonly terminalId: string;
    };

export interface PermissionToolCall {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly rawInput?: unknown;
  readonly locations: readonly PermissionLocation[];
  readonly content: readonly PermissionContent[];
}

export interface PermissionRequest {
  readonly toolCall: PermissionToolCall;
  readonly options: readonly PermissionOption[];
}

export type PermissionDecision =
  | {
      readonly outcome: 'selected';
      readonly optionId: string;
    }
  | {
      readonly outcome: 'cancelled';
    };

/**
 * Decides an ACP tool permission request using the active ADK invocation.
 */
export type PermissionHandler = (
  context: ReadonlyContext,
  request: PermissionRequest,
  signal: AbortSignal,
) => PermissionDecision | Promise<PermissionDecision>;

export function protocolPermissionHandler(
  handler: PermissionHandler | undefined,
): ProtocolPermissionHandler<ReadonlyContext> | undefined {
  if (!handler) {
    return undefined;
  }
  return async (request, context, signal) => {
    if (!context) {
      return cancelledResponse();
    }
    const decision = await handler(
      context,
      permissionRequestFromProtocol(request),
      signal,
    );
    if (decision.outcome !== 'selected') {
      return cancelledResponse();
    }
    const optionId = decision.optionId.trim();
    return optionId !== '' &&
      request.options.some((option) => option.optionId === optionId)
      ? {outcome: {outcome: 'selected', optionId}}
      : cancelledResponse();
  };
}

function permissionRequestFromProtocol(
  request: acp.RequestPermissionRequest,
): PermissionRequest {
  return {
    toolCall: {
      id: request.toolCall.toolCallId,
      title: request.toolCall.title?.trim() ?? '',
      kind: request.toolCall.kind ?? '',
      ...(request.toolCall.rawInput === undefined
        ? {}
        : {rawInput: structuredClone(request.toolCall.rawInput)}),
      locations: (request.toolCall.locations ?? []).map((location) => ({
        path: location.path.trim(),
        ...(location.line == null ? {} : {line: location.line}),
      })),
      content: permissionContentFromProtocol(request.toolCall.content ?? []),
    },
    options: request.options.map((option) => ({
      id: option.optionId,
      name: option.name.trim(),
      kind: option.kind,
    })),
  };
}

function permissionContentFromProtocol(
  content: readonly acp.ToolCallContent[],
): PermissionContent[] {
  const result: PermissionContent[] = [];
  for (const item of content) {
    switch (item.type) {
      case 'content':
        if (item.content.type === 'text') {
          result.push({kind: 'text', text: item.content.text.trim()});
        }
        break;
      case 'diff':
        result.push({
          kind: 'diff',
          path: item.path.trim(),
          ...(item.oldText === undefined ? {} : {oldText: item.oldText}),
          newText: item.newText,
        });
        break;
      case 'terminal':
        result.push({
          kind: 'terminal',
          terminalId: item.terminalId.trim(),
        });
        break;
    }
  }
  return result;
}

function cancelledResponse(): acp.RequestPermissionResponse {
  return {outcome: {outcome: 'cancelled'}};
}

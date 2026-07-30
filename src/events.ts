import type * as acp from '@agentclientprotocol/sdk';
import {createEvent, createEventActions, type Event} from '@google/adk';

import {
  ACP_PROVIDER_ERROR_METADATA_KEY,
  providerErrorFromMetadata,
} from './errors/provider-error.js';
import {emitDiagnostic, type DiagnosticLogger} from './logging.js';
import {
  ACP_PLAN_STATE_KEY,
  ACP_SESSION_STATE_KEY,
  booleanSessionConfig,
  buildSessionState,
  selectSessionConfig,
  type SessionConfigValue,
} from './session.js';

export const ACP_MESSAGE_ID_METADATA_KEY = 'acp_message_id';
export const ACP_TOOL_CALL_NAME = 'acp_tool_call';
export const ACP_TOOL_CALL_UPDATE_NAME = 'acp_tool_call_update';

type AdkContent = NonNullable<Event['content']>;
type AdkPart = NonNullable<AdkContent['parts']>[number];
type AdkUsage = NonNullable<Event['usageMetadata']>;

/**
 * Google Gen AI finish reason produced from an ACP prompt stop reason.
 */
export type AcpFinishReason = NonNullable<Event['finishReason']>;

export interface MapAcpSessionUpdateOptions {
  readonly invocationId: string;
  readonly author: string;
  readonly branch?: string;
  readonly notification: acp.SessionNotification;
  readonly logger?: DiagnosticLogger;
}

export interface AcpTerminalError {
  readonly code: string;
  readonly message: string;
}

export interface CreateAcpCompletionEventOptions {
  readonly invocationId: string;
  readonly author: string;
  readonly branch?: string;
  readonly response: acp.PromptResponse;
  readonly content?: AdkContent;
  readonly stateDelta?: Readonly<Record<string, unknown>>;
  readonly terminalError?: AcpTerminalError;
}

/**
 * Maps one stable ACP session update to an ADK event.
 *
 * Extensible or malformed updates are diagnosed without exposing their
 * payload and are ignored.
 */
export function mapAcpSessionUpdate(
  options: MapAcpSessionUpdateOptions,
): Event | undefined {
  const update = options.notification.update as unknown;
  if (!isRecord(update) || typeof update.sessionUpdate !== 'string') {
    return ignoreUpdate(options.logger, 'unknown', 'malformed update');
  }

  const kind = update.sessionUpdate;
  switch (kind) {
    case 'user_message_chunk':
      return mapMessageChunk(options, update, 'user', false);
    case 'agent_message_chunk':
      return mapMessageChunk(options, update, options.author, false);
    case 'agent_thought_chunk':
      return mapMessageChunk(options, update, options.author, true);
    case 'tool_call':
      return mapToolCall(options, update);
    case 'tool_call_update':
      return mapToolCallUpdate(options, update);
    case 'plan':
      return mapPlan(options, update);
    case 'plan_update':
      return mapPlanUpdate(options, update);
    case 'plan_removed':
      return mapPlanRemoved(options, update);
    case 'current_mode_update':
      return mapCurrentMode(options, update);
    case 'config_option_update':
      return mapConfigOptions(options, update);
    case 'usage_update':
      return mapUsageUpdate(options, update);
    case 'available_commands_update':
    case 'session_info_update':
      return ignoreUpdate(options.logger, kind, 'non-user-visible update');
    default:
      return ignoreUpdate(options.logger, kind, 'unsupported update');
  }
}

/**
 * Creates the terminal ADK event for an ACP prompt response.
 */
export function createAcpCompletionEvent(
  options: CreateAcpCompletionEventOptions,
): Event {
  const usageMetadata = mapAcpUsage(options.response.usage);
  const event = createEvent({
    invocationId: options.invocationId,
    author: options.author,
    ...(options.branch === undefined ? {} : {branch: options.branch}),
    actions: createEventActions({
      stateDelta: structuredClone(options.stateDelta ?? {}),
    }),
    finishReason: mapAcpStopReason(options.response.stopReason),
    turnComplete: true,
    ...(options.content ? {content: options.content} : {}),
    ...(usageMetadata === undefined ? {} : {usageMetadata}),
  });

  applyProviderError(event, options.response._meta);
  if (visibleText(options.content) === '') {
    const terminalError =
      options.terminalError ??
      terminalErrorFromPromptMetadata(options.response._meta);
    if (terminalError) {
      event.errorCode = terminalError.code;
      event.errorMessage = terminalError.message;
    }
  }
  return event;
}

/**
 * Maps an ACP stop reason to the corresponding Google Gen AI finish reason.
 */
export function mapAcpStopReason(
  reason: acp.StopReason | (string & {}),
): AcpFinishReason {
  switch (reason) {
    case 'end_turn':
      return 'STOP' as AcpFinishReason;
    case 'max_tokens':
      return 'MAX_TOKENS' as AcpFinishReason;
    case 'refusal':
      return 'PROHIBITED_CONTENT' as AcpFinishReason;
    case 'cancelled':
    case 'max_turn_requests':
      return 'OTHER' as AcpFinishReason;
    default:
      return 'FINISH_REASON_UNSPECIFIED' as AcpFinishReason;
  }
}

/**
 * Maps cumulative ACP prompt usage to ADK usage metadata.
 */
export function mapAcpUsage(
  usage: acp.Usage | null | undefined,
): AdkUsage | undefined {
  if (!usage) {
    return undefined;
  }
  return {
    promptTokenCount: usage.inputTokens,
    candidatesTokenCount: usage.outputTokens,
    totalTokenCount: usage.totalTokens,
    ...(usage.cachedReadTokens == null
      ? {}
      : {cachedContentTokenCount: usage.cachedReadTokens}),
    ...(usage.thoughtTokens == null
      ? {}
      : {thoughtsTokenCount: usage.thoughtTokens}),
  };
}

/**
 * Parses a terminal error carried by a prompt response `_meta.error` object.
 */
export function terminalErrorFromPromptMetadata(
  metadata: Readonly<Record<string, unknown>> | null | undefined,
): AcpTerminalError | undefined {
  if (!metadata || !isRecord(metadata.error)) {
    return undefined;
  }
  return terminalErrorFromValue(metadata.error);
}

function mapMessageChunk(
  options: MapAcpSessionUpdateOptions,
  update: Record<string, unknown>,
  author: string,
  thought: boolean,
): Event | undefined {
  const part = mapContentBlock(update.content);
  if (!part) {
    return ignoreUpdate(
      options.logger,
      stringValue(update.sessionUpdate) || 'unknown',
      'malformed or unsupported content',
    );
  }
  if (thought) {
    part.thought = true;
  }
  const event = mappedEvent(options, {
    author,
    content: {role: author === 'user' ? 'user' : 'model', parts: [part]},
    partial: true,
  });
  if (author !== 'user') {
    const metadata = isRecord(update._meta) ? update._meta : undefined;
    const metadataMessageId = stringValue(metadata?.messageId).trim();
    const messageId = stringValue(update.messageId).trim() || metadataMessageId;
    if (messageId !== '') {
      event.customMetadata = {
        ...(event.customMetadata ?? {}),
        [ACP_MESSAGE_ID_METADATA_KEY]: messageId,
      };
    }
    applyProviderError(event, metadata);
  }
  return event;
}

function mapToolCall(
  options: MapAcpSessionUpdateOptions,
  update: Record<string, unknown>,
): Event | undefined {
  const id = stringValue(update.toolCallId).trim();
  const title = stringValue(update.title).trim();
  if (id === '' || title === '') {
    return ignoreUpdate(options.logger, 'tool_call', 'malformed tool call');
  }
  const status = optionalString(update.status);
  const event = mappedEvent(options, {
    content: {
      role: 'model',
      parts: [
        {
          functionCall: {
            id,
            name: ACP_TOOL_CALL_NAME,
            args: compactRecord({
              kind: optionalString(update.kind),
              status,
              title,
              name: optionalString(update.name),
              content: update.content,
              locations: update.locations,
              rawInput: update.rawInput,
              rawOutput: update.rawOutput,
            }),
          },
        },
      ],
    },
  });
  if (isLongRunningToolStatus(status)) {
    event.longRunningToolIds = [id];
  }
  return event;
}

function mapToolCallUpdate(
  options: MapAcpSessionUpdateOptions,
  update: Record<string, unknown>,
): Event | undefined {
  const id = stringValue(update.toolCallId).trim();
  if (id === '') {
    return ignoreUpdate(
      options.logger,
      'tool_call_update',
      'malformed tool call update',
    );
  }
  const status = optionalString(update.status);
  const event = mappedEvent(options, {
    content: {
      role: 'model',
      parts: [
        {
          functionResponse: {
            id,
            name: ACP_TOOL_CALL_UPDATE_NAME,
            response: compactRecord({
              kind: optionalString(update.kind),
              status,
              title: optionalString(update.title),
              name: optionalString(update.name),
              content: update.content,
              locations: update.locations,
              rawInput: update.rawInput,
              rawOutput: update.rawOutput,
            }),
          },
        },
      ],
    },
  });
  if (isLongRunningToolStatus(status)) {
    event.longRunningToolIds = [id];
  }
  return event;
}

function mapPlan(
  options: MapAcpSessionUpdateOptions,
  update: Record<string, unknown>,
): Event | undefined {
  const entries = mapPlanEntries(update.entries);
  return entries
    ? stateEvent(options, {[ACP_PLAN_STATE_KEY]: {entries}})
    : ignoreUpdate(options.logger, 'plan', 'empty or malformed plan');
}

function mapPlanUpdate(
  options: MapAcpSessionUpdateOptions,
  update: Record<string, unknown>,
): Event | undefined {
  if (!isRecord(update.plan)) {
    return ignoreUpdate(options.logger, 'plan_update', 'malformed plan update');
  }
  const plan = update.plan;
  const planId = stringValue(plan.planId).trim();
  const type = stringValue(plan.type);
  if (planId === '') {
    return ignoreUpdate(
      options.logger,
      'plan_update',
      'missing plan identifier',
    );
  }
  if (type === 'items') {
    const entries = mapPlanEntries(plan.entries);
    return entries
      ? stateEvent(options, {
          [ACP_PLAN_STATE_KEY]: {plan_id: planId, type, entries},
        })
      : ignoreUpdate(options.logger, 'plan_update', 'malformed plan items');
  }
  if (type === 'file') {
    const uri = stringValue(plan.uri).trim();
    return uri === ''
      ? ignoreUpdate(options.logger, 'plan_update', 'malformed plan file')
      : stateEvent(options, {
          [ACP_PLAN_STATE_KEY]: {plan_id: planId, type, uri},
        });
  }
  if (type === 'markdown') {
    return typeof plan.content !== 'string'
      ? ignoreUpdate(options.logger, 'plan_update', 'malformed markdown plan')
      : stateEvent(options, {
          [ACP_PLAN_STATE_KEY]: {
            plan_id: planId,
            type,
            content: plan.content,
          },
        });
  }
  return ignoreUpdate(options.logger, 'plan_update', 'unsupported plan type');
}

function mapPlanRemoved(
  options: MapAcpSessionUpdateOptions,
  update: Record<string, unknown>,
): Event | undefined {
  const planId = stringValue(update.planId).trim();
  return planId === ''
    ? ignoreUpdate(options.logger, 'plan_removed', 'missing plan identifier')
    : stateEvent(options, {
        [ACP_PLAN_STATE_KEY]: {plan_id: planId, removed: true},
      });
}

function mapCurrentMode(
  options: MapAcpSessionUpdateOptions,
  update: Record<string, unknown>,
): Event | undefined {
  const sessionId = stringValue(options.notification.sessionId).trim();
  const mode = stringValue(update.currentModeId).trim();
  if (sessionId === '' || mode === '') {
    return ignoreUpdate(
      options.logger,
      'current_mode_update',
      'malformed mode update',
    );
  }
  return stateEvent(options, {
    [ACP_SESSION_STATE_KEY]: buildSessionState(sessionId, {}, [
      selectSessionConfig('mode', mode),
    ]),
  });
}

function mapConfigOptions(
  options: MapAcpSessionUpdateOptions,
  update: Record<string, unknown>,
): Event | undefined {
  const sessionId = stringValue(options.notification.sessionId).trim();
  if (sessionId === '' || !Array.isArray(update.configOptions)) {
    return ignoreUpdate(
      options.logger,
      'config_option_update',
      'malformed config update',
    );
  }
  const values: SessionConfigValue[] = [];
  for (const option of update.configOptions) {
    if (!isRecord(option)) {
      continue;
    }
    const id = stringValue(option.id).trim();
    if (id === '') {
      continue;
    }
    if (option.type === 'boolean' && typeof option.currentValue === 'boolean') {
      values.push(booleanSessionConfig(id, option.currentValue));
    } else if (option.type === 'select') {
      const value = stringValue(option.currentValue).trim();
      if (value !== '') {
        values.push(selectSessionConfig(id, value));
      }
    }
  }
  if (values.length === 0) {
    return ignoreUpdate(
      options.logger,
      'config_option_update',
      'empty config update',
    );
  }
  return stateEvent(options, {
    [ACP_SESSION_STATE_KEY]: buildSessionState(sessionId, {}, values),
  });
}

function mapUsageUpdate(
  options: MapAcpSessionUpdateOptions,
  update: Record<string, unknown>,
): Event | undefined {
  let usage: AdkUsage | undefined;
  const size = numberValue(update.size);
  const used = numberValue(update.used);
  if (size !== undefined || used !== undefined) {
    if ((size ?? 0) !== 0 || (used ?? 0) !== 0) {
      usage = {
        promptTokenCount: size ?? 0,
        totalTokenCount: used ?? 0,
      };
    }
  } else {
    const promptTokenCount = numberValue(update.inputTokens);
    const candidatesTokenCount = numberValue(update.outputTokens);
    const totalTokenCount = numberValue(update.totalTokens);
    const cachedContentTokenCount = numberValue(update.cachedReadTokens);
    if (
      promptTokenCount !== undefined ||
      candidatesTokenCount !== undefined ||
      totalTokenCount !== undefined ||
      cachedContentTokenCount !== undefined
    ) {
      usage = {
        ...(promptTokenCount === undefined ? {} : {promptTokenCount}),
        ...(candidatesTokenCount === undefined ? {} : {candidatesTokenCount}),
        ...(totalTokenCount === undefined ? {} : {totalTokenCount}),
        ...(cachedContentTokenCount === undefined
          ? {}
          : {cachedContentTokenCount}),
      };
    }
  }
  return usage
    ? mappedEvent(options, {usageMetadata: usage, partial: true})
    : ignoreUpdate(options.logger, 'usage_update', 'empty usage update');
}

function stateEvent(
  options: MapAcpSessionUpdateOptions,
  stateDelta: Record<string, unknown>,
): Event {
  return mappedEvent(options, {
    actions: createEventActions({stateDelta}),
    partial: true,
  });
}

function mappedEvent(
  options: MapAcpSessionUpdateOptions,
  params: Partial<Event>,
): Event {
  return createEvent({
    invocationId: options.invocationId,
    author: options.author,
    ...(options.branch === undefined ? {} : {branch: options.branch}),
    ...params,
  });
}

function mapContentBlock(value: unknown): AdkPart | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  switch (value.type) {
    case 'text':
      return typeof value.text === 'string' && value.text !== ''
        ? {text: value.text}
        : undefined;
    case 'image':
      return mapMedia(value, 'image/jpeg', true);
    case 'audio':
      return mapMedia(value, 'audio/wav', false);
    case 'resource_link': {
      const uri = stringValue(value.uri).trim();
      return uri === ''
        ? undefined
        : {
            fileData: {
              fileUri: uri,
              mimeType:
                stringValue(value.mimeType).trim() ||
                'application/octet-stream',
            },
          };
    }
    case 'resource':
      return mapEmbeddedResource(value.resource);
    default:
      return undefined;
  }
}

function mapMedia(
  value: Record<string, unknown>,
  defaultMimeType: string,
  allowUri: boolean,
): AdkPart | undefined {
  const mimeType = stringValue(value.mimeType).trim() || defaultMimeType;
  const data = stringValue(value.data).trim();
  if (data !== '' && validBase64(data)) {
    return {inlineData: {data, mimeType}};
  }
  const uri = allowUri ? stringValue(value.uri).trim() : '';
  return uri === '' ? undefined : {fileData: {fileUri: uri, mimeType}};
}

function mapEmbeddedResource(value: unknown): AdkPart | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  if (typeof value.text === 'string' && value.text !== '') {
    return {text: value.text};
  }
  const blob = stringValue(value.blob).trim();
  return blob !== '' && validBase64(blob)
    ? {
        inlineData: {
          data: blob,
          mimeType:
            stringValue(value.mimeType).trim() || 'application/octet-stream',
        },
      }
    : undefined;
}

function mapPlanEntries(value: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined;
  }
  const entries: Record<string, unknown>[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      return undefined;
    }
    const content = stringValue(entry.content).trim();
    const status = stringValue(entry.status).trim();
    const priority = stringValue(entry.priority).trim();
    if (content === '' || status === '' || priority === '') {
      return undefined;
    }
    entries.push({content, status, priority});
  }
  return entries;
}

function applyProviderError(
  event: Event,
  metadata: Readonly<Record<string, unknown>> | null | undefined,
): void {
  const providerError = providerErrorFromMetadata(metadata);
  if (!providerError) {
    return;
  }
  event.errorCode = `acp_provider_error:${providerError.kind}`;
  event.errorMessage = providerError.message;
  event.customMetadata = {
    ...(event.customMetadata ?? {}),
    [ACP_PROVIDER_ERROR_METADATA_KEY]: providerError.toMetadata(),
  };
}

function terminalErrorFromValue(
  value: Readonly<Record<string, unknown>>,
): AcpTerminalError | undefined {
  const message =
    stringValue(value.message).trim() ||
    stringValue(value.additionalDetails).trim();
  if (message === '') {
    return undefined;
  }
  for (const key of ['code', 'kind', 'type', 'codexErrorInfo']) {
    const code = terminalErrorCode(value[key]);
    if (code !== '') {
      return {code, message};
    }
  }
  return {code: 'provider_error', message};
}

function terminalErrorCode(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (isRecord(value) && Object.keys(value).length === 1) {
    return Object.keys(value)[0] ?? '';
  }
  return '';
}

function visibleText(content: AdkContent | undefined): string {
  return (
    content?.parts
      ?.filter((part) => !part.thought && typeof part.text === 'string')
      .map((part) => part.text)
      .join('') ?? ''
  );
}

function isLongRunningToolStatus(value: string | undefined): boolean {
  return value === 'pending' || value === 'in_progress';
}

function validBase64(value: string): boolean {
  return (
    value.length % 4 === 0 &&
    /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      value,
    )
  );
}

function compactRecord(
  value: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  );
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function ignoreUpdate(
  logger: DiagnosticLogger | undefined,
  updateKind: string,
  reason: string,
): Event | undefined {
  emitDiagnostic(logger, {
    level: 'debug',
    component: 'acp.events',
    message: 'ignored ACP session update',
    data: {updateKind, reason},
  });
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

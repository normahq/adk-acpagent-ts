import {stat} from 'node:fs/promises';
import {resolve} from 'node:path';

import * as acp from '@agentclientprotocol/sdk';

import {
  buildSessionMetadata,
  type ResolvedInstructions,
} from './instructions.js';
import {emitDiagnostic, type DiagnosticLogger} from './logging.js';

export const ACP_SESSION_STATE_KEY = 'acp_session';
export const ACP_PLAN_STATE_KEY = 'acp_plan';
export const ACP_CWD_STATE_KEY = 'cwd';

export type SessionConfigValue =
  | {
      readonly id: string;
      readonly type: 'select';
      readonly value: string;
    }
  | {
      readonly id: string;
      readonly type: 'boolean';
      readonly value: boolean;
    };

export interface ResolvedSessionConfig {
  readonly sessionId?: string;
  readonly cwd: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly configValues: readonly SessionConfigValue[];
}

export interface RemoteSession {
  readonly id: string;
  readonly cwd: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly configValues: readonly SessionConfigValue[];
  readonly fresh: boolean;
  readonly resumed: boolean;
  readonly firstPromptInstructions: string;
  readonly stateDelta: Readonly<Record<string, unknown>>;
}

export interface SessionRpcClient {
  readonly initializeResponse: acp.InitializeResponse;
  request<Response>(
    method: string,
    params?: unknown,
    options?: acp.SendRequestOptions,
  ): Promise<Response>;
}

export interface AcpSessionManagerOptions {
  readonly workingDirectory: string;
  readonly mcpServers?: readonly acp.McpServer[];
  readonly configValues?: readonly SessionConfigValue[];
  readonly reasoningEffort?: string;
  readonly logger?: DiagnosticLogger;
}

export interface FinalStateDeltaOptions {
  readonly plan?: unknown;
  readonly outputKey?: string;
  readonly output?: string;
}

const EMPTY_INSTRUCTIONS: ResolvedInstructions = {
  globalInstruction: '',
  instruction: '',
  combined: '',
};

/**
 * Creates a select-valued ACP session option.
 */
export function selectSessionConfig(
  id: string,
  value: string,
): SessionConfigValue {
  return {id, type: 'select', value};
}

/**
 * Creates a boolean-valued ACP session option.
 */
export function booleanSessionConfig(
  id: string,
  value: boolean,
): SessionConfigValue {
  return {id, type: 'boolean', value};
}

/**
 * Resolves and validates session settings without mutating ADK state.
 */
export async function resolveSessionConfig(
  state: Readonly<Record<string, unknown>>,
  options: Pick<
    AcpSessionManagerOptions,
    'workingDirectory' | 'configValues' | 'reasoningEffort'
  >,
): Promise<ResolvedSessionConfig> {
  let cwd = options.workingDirectory.trim();
  if (Object.hasOwn(state, ACP_CWD_STATE_KEY)) {
    const override = state[ACP_CWD_STATE_KEY];
    if (typeof override !== 'string') {
      throw new Error(
        `ADK session state ${ACP_CWD_STATE_KEY} must be a string`,
      );
    }
    cwd = override.trim();
  }

  let sessionId: string | undefined;
  let metadata: Record<string, unknown> | undefined;
  let configValues = normalizeSessionConfigValues(options.configValues ?? []);
  if (Object.hasOwn(state, ACP_SESSION_STATE_KEY)) {
    const rawSession = state[ACP_SESSION_STATE_KEY];
    if (!isRecord(rawSession)) {
      throw new Error(
        `ADK session state ${ACP_SESSION_STATE_KEY} must be an object`,
      );
    }
    if (Object.hasOwn(rawSession, 'meta')) {
      const rawMetadata = rawSession.meta;
      if (!isRecord(rawMetadata)) {
        throw new Error(
          `ADK session state ${ACP_SESSION_STATE_KEY}.meta must be an object`,
        );
      }
      metadata = structuredClone(rawMetadata);
    }
    if (Object.hasOwn(rawSession, 'session_id')) {
      if (typeof rawSession.session_id !== 'string') {
        throw new Error(
          `ADK session state ${ACP_SESSION_STATE_KEY}.session_id must be a string`,
        );
      }
      sessionId = rawSession.session_id.trim() || undefined;
    }
    if (Object.hasOwn(rawSession, 'config_values')) {
      configValues = mergeSessionConfigValues(
        configValues,
        parseSessionConfigValues(rawSession.config_values),
      );
    }
  }

  metadata = buildSessionMetadata(
    metadata,
    EMPTY_INSTRUCTIONS,
    options.reasoningEffort,
  );
  if (cwd === '') {
    throw new Error('ACP session cwd is empty');
  }
  const absoluteCwd = resolve(cwd);
  let info;
  try {
    info = await stat(absoluteCwd);
  } catch (error) {
    throw new Error(
      `cannot access ACP session cwd ${JSON.stringify(absoluteCwd)}`,
      {
        cause: error,
      },
    );
  }
  if (!info.isDirectory()) {
    throw new Error(
      `ACP session cwd ${JSON.stringify(absoluteCwd)} is not a directory`,
    );
  }

  return {
    ...(sessionId === undefined ? {} : {sessionId}),
    cwd: absoluteCwd,
    metadata,
    configValues,
  };
}

/**
 * Owns ACP session binding and stale-session recovery for an ADK agent.
 */
export class AcpSessionManager {
  private readonly client: SessionRpcClient;
  private readonly options: AcpSessionManagerOptions;

  constructor(client: SessionRpcClient, options: AcpSessionManagerOptions) {
    this.client = client;
    this.options = options;
  }

  /**
   * Reuses a state-bound active session or creates a new remote session.
   */
  async ensure(
    state: Readonly<Record<string, unknown>>,
    instructions: ResolvedInstructions = EMPTY_INSTRUCTIONS,
    signal?: AbortSignal,
  ): Promise<RemoteSession> {
    const config = await resolveSessionConfig(state, this.options);
    if (config.sessionId) {
      return remoteSession(config, config.sessionId, false, false, '');
    }
    return this.create(config, instructions, signal);
  }

  /**
   * Recovers after a stale prompt binding through resume or session/new.
   */
  async recover(
    state: Readonly<Record<string, unknown>>,
    promptError: unknown,
    instructions: ResolvedInstructions = EMPTY_INSTRUCTIONS,
    signal?: AbortSignal,
  ): Promise<RemoteSession> {
    const config = await resolveSessionConfig(state, this.options);
    if (config.sessionId && this.supportsResume()) {
      try {
        const response = await this.client.request<acp.ResumeSessionResponse>(
          acp.methods.agent.session.resume,
          {
            sessionId: config.sessionId,
            cwd: config.cwd,
            mcpServers: [...(this.options.mcpServers ?? [])],
            ...metadataParameter(config.metadata),
          } satisfies acp.ResumeSessionRequest,
          sendOptions(signal),
        );
        const configValues = await this.applySessionConfig(
          config.sessionId,
          config.configValues,
          response.configOptions ?? [],
          response.modes,
          signal,
        );
        emitDiagnostic(this.options.logger, {
          level: 'debug',
          component: 'acp.session',
          message: 'resumed ACP session after prompt failure',
          data: {sessionId: config.sessionId},
        });
        return remoteSession(
          {...config, configValues},
          config.sessionId,
          false,
          true,
          '',
        );
      } catch (error) {
        if (isSessionAlreadyExistsError(error)) {
          return remoteSession(config, config.sessionId, false, false, '');
        }
        if (!isAcpSessionNotFoundError(error)) {
          throw new Error(
            `resume ACP session ${JSON.stringify(config.sessionId)} after prompt failure: ${errorMessage(error)}`,
            {cause: error},
          );
        }
        emitDiagnostic(this.options.logger, {
          level: 'warn',
          component: 'acp.session',
          message: 'ACP session is stale; creating a replacement',
          data: {sessionId: config.sessionId},
        });
      }
    }

    try {
      return await this.create(config, instructions, signal);
    } catch (error) {
      throw new Error(
        `recover ACP session after prompt failure ${JSON.stringify(errorMessage(promptError))}: ${errorMessage(error)}`,
        {cause: error},
      );
    }
  }

  private supportsResume(): boolean {
    return (
      this.client.initializeResponse.agentCapabilities?.sessionCapabilities
        ?.resume != null
    );
  }

  private async create(
    config: ResolvedSessionConfig,
    instructions: ResolvedInstructions,
    signal: AbortSignal | undefined,
  ): Promise<RemoteSession> {
    const metadata = buildSessionMetadata(config.metadata, instructions);
    const response = await this.client.request<acp.NewSessionResponse>(
      acp.methods.agent.session.new,
      {
        cwd: config.cwd,
        mcpServers: [...(this.options.mcpServers ?? [])],
        ...metadataParameter(metadata),
      } satisfies acp.NewSessionRequest,
      sendOptions(signal),
    );
    const sessionId = response.sessionId.trim();
    if (sessionId === '') {
      throw new Error('ACP session/new returned an empty session ID');
    }
    const configValues = await this.applySessionConfig(
      sessionId,
      config.configValues,
      response.configOptions ?? [],
      response.modes,
      signal,
    );
    emitDiagnostic(this.options.logger, {
      level: 'debug',
      component: 'acp.session',
      message: 'created ACP session',
      data: {sessionId, cwd: config.cwd},
    });
    return remoteSession(
      {...config, metadata, configValues},
      sessionId,
      true,
      false,
      instructions.combined.trim(),
    );
  }

  private async applySessionConfig(
    sessionId: string,
    desiredValues: readonly SessionConfigValue[],
    initialOptions: readonly acp.SessionConfigOption[],
    modes: acp.SessionModeState | null | undefined,
    signal: AbortSignal | undefined,
  ): Promise<SessionConfigValue[]> {
    let currentOptions = [...initialOptions];
    let currentMode = modes?.currentModeId.trim() ?? '';
    for (const desired of normalizeSessionConfigValues(desiredValues)) {
      const option = currentOptions.find(
        (candidate) => candidate.id.trim() === desired.id,
      );
      if (option) {
        const request = configOptionRequest(sessionId, desired, option);
        try {
          const response =
            await this.client.request<acp.SetSessionConfigOptionResponse>(
              acp.methods.agent.session.setConfigOption,
              request,
              sendOptions(signal),
            );
          currentOptions = response.configOptions;
        } catch (error) {
          if (isMethodNotFoundError(error)) {
            continue;
          }
          throw new Error(
            `set ACP session config option ${JSON.stringify(desired.id)}: ${errorMessage(error)}`,
            {cause: error},
          );
        }
        continue;
      }
      if (desired.id === 'mode' && modes) {
        if (desired.type !== 'select') {
          throw new Error('ACP session mode requires a select value');
        }
        try {
          await this.client.request<acp.SetSessionModeResponse>(
            acp.methods.agent.session.setMode,
            {
              sessionId,
              modeId: desired.value,
            } satisfies acp.SetSessionModeRequest,
            sendOptions(signal),
          );
          currentMode = desired.value;
        } catch (error) {
          if (isMethodNotFoundError(error)) {
            continue;
          }
          throw new Error(`set ACP session mode: ${errorMessage(error)}`, {
            cause: error,
          });
        }
      }
    }
    return collectSessionConfigValues(currentOptions, currentMode);
  }
}

/**
 * Serializes a durable ACP binding for Event.actions.stateDelta.
 */
export function buildSessionState(
  sessionId: string,
  metadata: Readonly<Record<string, unknown>>,
  configValues: readonly SessionConfigValue[],
): Record<string, unknown> {
  const normalizedSessionId = sessionId.trim();
  if (normalizedSessionId === '') {
    throw new Error('ACP session ID is required');
  }
  const result: Record<string, unknown> = {session_id: normalizedSessionId};
  const normalized = normalizeSessionConfigValues(configValues);
  if (normalized.length > 0) {
    result.config_values = normalized.map((value) =>
      value.type === 'boolean'
        ? {id: value.id, type: 'boolean', value: value.value}
        : {id: value.id, value: value.value},
    );
  }
  const normalizedMetadata = buildSessionMetadata(metadata, EMPTY_INSTRUCTIONS);
  if (Object.keys(normalizedMetadata).length > 0) {
    result.meta = normalizedMetadata;
  }
  return result;
}

/**
 * Builds the final non-partial event state delta without mutating any input.
 */
export function buildFinalStateDelta(
  session: Pick<RemoteSession, 'id' | 'metadata' | 'configValues'>,
  options: FinalStateDeltaOptions = {},
): Record<string, unknown> {
  const delta: Record<string, unknown> = {
    [ACP_SESSION_STATE_KEY]: buildSessionState(
      session.id,
      session.metadata,
      session.configValues,
    ),
  };
  if (options.plan !== undefined) {
    delta[ACP_PLAN_STATE_KEY] = structuredClone(options.plan);
  }
  const outputKey = options.outputKey?.trim() ?? '';
  const output = options.output ?? '';
  if (outputKey !== '' && output !== '') {
    delta[outputKey] = output;
  }
  return delta;
}

function remoteSession(
  config: ResolvedSessionConfig,
  sessionId: string,
  fresh: boolean,
  resumed: boolean,
  firstPromptInstructions: string,
): RemoteSession {
  return {
    id: sessionId,
    cwd: config.cwd,
    metadata: structuredClone(config.metadata),
    configValues: normalizeSessionConfigValues(config.configValues),
    fresh,
    resumed,
    firstPromptInstructions,
    stateDelta: {
      [ACP_SESSION_STATE_KEY]: buildSessionState(
        sessionId,
        config.metadata,
        config.configValues,
      ),
    },
  };
}

function normalizeSessionConfigValues(
  values: readonly SessionConfigValue[],
): SessionConfigValue[] {
  const normalized: SessionConfigValue[] = [];
  for (const value of values) {
    const id = value.id.trim();
    if (id === '') {
      continue;
    }
    if (value.type === 'boolean') {
      normalized.push(booleanSessionConfig(id, value.value));
      continue;
    }
    const selected = value.value.trim();
    if (selected !== '') {
      normalized.push(selectSessionConfig(id, selected));
    }
  }
  return normalized;
}

function mergeSessionConfigValues(
  defaults: readonly SessionConfigValue[],
  overrides: readonly SessionConfigValue[],
): SessionConfigValue[] {
  const merged = normalizeSessionConfigValues(defaults);
  const indexes = new Map(merged.map((value, index) => [value.id, index]));
  for (const override of normalizeSessionConfigValues(overrides)) {
    const index = indexes.get(override.id);
    if (index === undefined) {
      indexes.set(override.id, merged.length);
      merged.push(override);
    } else {
      merged[index] = override;
    }
  }
  return merged;
}

function parseSessionConfigValues(raw: unknown): SessionConfigValue[] {
  if (!Array.isArray(raw)) {
    throw new Error('config_values must be an array');
  }
  const values: SessionConfigValue[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) {
      throw new Error('config_values must be an array of objects');
    }
    if (!Object.hasOwn(entry, 'id')) {
      throw new Error('config_values entry is missing "id"');
    }
    if (typeof entry.id !== 'string') {
      throw new Error('config_values entry "id" must be a string');
    }
    if (!Object.hasOwn(entry, 'value')) {
      throw new Error('config_values entry is missing "value"');
    }
    if (entry.type === 'boolean') {
      if (typeof entry.value !== 'boolean') {
        throw new Error(
          'boolean config_values entry must have a boolean value',
        );
      }
      values.push(booleanSessionConfig(entry.id, entry.value));
    } else {
      if (typeof entry.value !== 'string') {
        throw new Error('select config_values entry must have a string value');
      }
      values.push(selectSessionConfig(entry.id, entry.value));
    }
  }
  return normalizeSessionConfigValues(values);
}

function configOptionRequest(
  sessionId: string,
  desired: SessionConfigValue,
  option: acp.SessionConfigOption,
): acp.SetSessionConfigOptionRequest {
  if (option.type === 'boolean') {
    if (desired.type !== 'boolean') {
      throw new Error(
        `ACP session config option ${JSON.stringify(desired.id)} requires a boolean value`,
      );
    }
    return {
      sessionId,
      configId: desired.id,
      type: 'boolean',
      value: desired.value,
    };
  }
  if (desired.type !== 'select') {
    throw new Error(
      `ACP session config option ${JSON.stringify(desired.id)} requires a select value`,
    );
  }
  return {sessionId, configId: desired.id, value: desired.value};
}

function collectSessionConfigValues(
  options: readonly acp.SessionConfigOption[],
  currentMode: string,
): SessionConfigValue[] {
  const values: SessionConfigValue[] = [];
  const seen = new Set<string>();
  for (const option of options) {
    const id = option.id.trim();
    if (id === '') {
      continue;
    }
    if (option.type === 'boolean') {
      values.push(booleanSessionConfig(id, option.currentValue));
    } else {
      const value = option.currentValue.trim();
      if (value === '') {
        continue;
      }
      values.push(selectSessionConfig(id, value));
    }
    seen.add(id);
  }
  const mode = currentMode.trim();
  if (mode !== '' && !seen.has('mode')) {
    values.push(selectSessionConfig('mode', mode));
  }
  return values;
}

function metadataParameter(
  metadata: Readonly<Record<string, unknown>>,
): Pick<acp.NewSessionRequest, '_meta'> {
  return Object.keys(metadata).length === 0
    ? {}
    : {_meta: structuredClone(metadata)};
}

function sendOptions(
  signal: AbortSignal | undefined,
): acp.SendRequestOptions | undefined {
  return signal ? {cancellationSignal: signal} : undefined;
}

function isMethodNotFoundError(error: unknown): boolean {
  return error instanceof acp.RequestError && error.code === -32601;
}

/**
 * Reports whether an ACP request failure indicates a stale session binding.
 */
export function isAcpSessionNotFoundError(error: unknown): boolean {
  if (!(error instanceof acp.RequestError)) {
    return false;
  }
  const text = `${error.message} ${errorData(error.data)}`.toLowerCase();
  return (
    text.includes('not found') ||
    text.includes('invalid thread id') ||
    text.includes('invalid session id')
  );
}

function isSessionAlreadyExistsError(error: unknown): boolean {
  return (
    error instanceof acp.RequestError &&
    `${error.message} ${errorData(error.data)}`
      .toLowerCase()
      .includes('already exists')
  );
}

function errorData(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

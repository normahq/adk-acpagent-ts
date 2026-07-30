import * as acp from '@agentclientprotocol/sdk';
import {
  BaseAgent,
  ReadonlyContext,
  createEvent,
  createEventActions,
  type AfterAgentCallback,
  type BeforeAgentCallback,
  type Event,
  type InvocationContext,
} from '@google/adk';

import {
  AcpClient,
  type AcpClientOptions,
  type AcpPromptMessage,
  type AcpStderr,
} from './client.js';
import {convertPromptContent, prependInstructions} from './content.js';
import {createAcpCompletionEvent, mapAcpSessionUpdate} from './events.js';
import {providerErrorFromWireData} from './errors/provider-error.js';
import {resolveInstructions, type AcpInstruction} from './instructions.js';
import type {DiagnosticLogger} from './logging.js';
import {convertMcpServers, type McpServerConfig} from './mcp.js';
import {
  protocolPermissionHandler,
  type PermissionHandler,
} from './permission.js';
import {
  ACP_PLAN_STATE_KEY,
  AcpSessionManager,
  buildFinalStateDelta,
  isAcpSessionNotFoundError,
  type RemoteSession,
  type SessionConfigValue,
} from './session.js';

const DEFAULT_AGENT_NAME = 'ACPAgent';
const DEFAULT_AGENT_DESCRIPTION = 'ACP coding agent exposed through ADK';
const PACKAGE_VERSION = '0.1.0';

export interface AcpAgentConfig {
  readonly command: readonly [string, ...string[]];
  readonly name?: string;
  readonly description?: string;
  readonly beforeAgentCallback?: BeforeAgentCallback;
  readonly afterAgentCallback?: AfterAgentCallback;
  readonly workingDirectory?: string;
  readonly clientName?: string;
  readonly clientVersion?: string;
  readonly stderr?: AcpStderr;
  readonly logger?: DiagnosticLogger;
  readonly permissionHandler?: PermissionHandler;
  readonly instruction?: AcpInstruction;
  readonly globalInstruction?: AcpInstruction;
  /**
   * @deprecated Use {@link AcpAgentConfig.instruction}.
   */
  readonly systemInstructions?: string;
  readonly reasoningEffort?: string;
  readonly sessionConfig?: readonly SessionConfigValue[];
  readonly mcpServers?: Readonly<Record<string, McpServerConfig>>;
  readonly outputKey?: string;
}

interface PromptRunResult {
  readonly response: acp.PromptResponse;
  readonly finalOutput: string;
  readonly latestPlan?: unknown;
}

interface AcpAgentDependencies {
  readonly client: AcpClient<ReadonlyContext>;
  readonly sessionManager: AcpSessionManager;
  readonly instruction?: AcpInstruction;
  readonly globalInstruction?: AcpInstruction;
  readonly outputKey: string;
  readonly logger?: DiagnosticLogger;
}

/**
 * Google ADK agent backed by one persistent ACP coding-agent subprocess.
 *
 * Construct instances with {@link createAcpAgent} and call {@link close} when
 * the agent is no longer needed.
 */
export class AcpAgent extends BaseAgent {
  private readonly client: AcpClient<ReadonlyContext>;
  private readonly sessionManager: AcpSessionManager;
  private readonly instruction: AcpInstruction | undefined;
  private readonly globalInstruction: AcpInstruction | undefined;
  private readonly outputKey: string;
  private readonly logger: DiagnosticLogger | undefined;

  private constructor(
    config: AcpAgentConfig,
    dependencies: AcpAgentDependencies,
  ) {
    super({
      name: normalizedOr(config.name, DEFAULT_AGENT_NAME),
      description: normalizedOr(config.description, DEFAULT_AGENT_DESCRIPTION),
      ...(config.beforeAgentCallback === undefined
        ? {}
        : {beforeAgentCallback: config.beforeAgentCallback}),
      ...(config.afterAgentCallback === undefined
        ? {}
        : {afterAgentCallback: config.afterAgentCallback}),
    });
    this.client = dependencies.client;
    this.sessionManager = dependencies.sessionManager;
    this.instruction = dependencies.instruction;
    this.globalInstruction = dependencies.globalInstruction;
    this.outputKey = dependencies.outputKey;
    this.logger = dependencies.logger;
  }

  /**
   * Starts and initializes the owned ACP subprocess.
   */
  static async create(config: AcpAgentConfig): Promise<AcpAgent> {
    const mcpServers = convertMcpServers(config.mcpServers);
    const workingDirectory = normalizedOr(
      config.workingDirectory,
      globalThis.process.cwd(),
    );
    const permissionHandler = protocolPermissionHandler(
      config.permissionHandler,
    );
    const clientOptions: AcpClientOptions<ReadonlyContext> = {
      command: config.command,
      workingDirectory,
      clientName: normalizedOr(config.clientName, 'adk-acpagent'),
      clientVersion: normalizedOr(config.clientVersion, PACKAGE_VERSION),
      ...(config.stderr === undefined ? {} : {stderr: config.stderr}),
      ...(config.logger === undefined ? {} : {logger: config.logger}),
      ...(permissionHandler === undefined ? {} : {permissionHandler}),
    };
    const client = await AcpClient.create<ReadonlyContext>(clientOptions);
    try {
      return new AcpAgent(config, {
        client,
        sessionManager: new AcpSessionManager(client, {
          workingDirectory,
          mcpServers,
          ...(config.sessionConfig === undefined
            ? {}
            : {configValues: config.sessionConfig}),
          ...(config.reasoningEffort?.trim()
            ? {reasoningEffort: config.reasoningEffort}
            : {}),
          ...(config.logger === undefined ? {} : {logger: config.logger}),
        }),
        ...instructionDependencies(config),
        outputKey: config.outputKey?.trim() ?? '',
        ...(config.logger === undefined ? {} : {logger: config.logger}),
      });
    } catch (error) {
      await client.close();
      throw error;
    }
  }

  /**
   * Idempotently stops the owned ACP subprocess.
   */
  close(): Promise<void> {
    return this.client.close();
  }

  protected override async *runAsyncImpl(
    context: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
    const readonlyContext = new ReadonlyContext(context);
    const instructions = await resolveInstructions(
      {
        ...(this.globalInstruction === undefined
          ? {}
          : {globalInstruction: this.globalInstruction}),
        ...(this.instruction === undefined
          ? {}
          : {instruction: this.instruction}),
      },
      readonlyContext,
    );
    const prompt = convertPromptContent(context.userContent);
    let remote = await this.sessionManager.ensure(
      context.session.state,
      instructions,
      context.abortSignal,
    );
    yield this.sessionStateEvent(context, remote);

    let result: PromptRunResult;
    try {
      result = yield* this.runPrompt(
        context,
        readonlyContext,
        remote,
        promptForRemote(remote, prompt),
      );
    } catch (error) {
      if (!isAcpSessionNotFoundError(error)) {
        throw normalizePromptError(error);
      }
      remote = await this.sessionManager.recover(
        context.session.state,
        error,
        instructions,
        context.abortSignal,
      );
      yield this.sessionStateEvent(context, remote);
      try {
        result = yield* this.runPrompt(
          context,
          readonlyContext,
          remote,
          promptForRemote(remote, prompt),
        );
      } catch (retryError) {
        throw normalizePromptError(retryError);
      }
    }

    const stateDelta = buildFinalStateDelta(remote, {
      ...(result.latestPlan === undefined ? {} : {plan: result.latestPlan}),
      ...(this.outputKey === '' ? {} : {outputKey: this.outputKey}),
      ...(result.finalOutput === '' ? {} : {output: result.finalOutput}),
    });
    yield createAcpCompletionEvent({
      invocationId: context.invocationId,
      author: this.name,
      ...(context.branch === undefined ? {} : {branch: context.branch}),
      response: result.response,
      ...(result.finalOutput === ''
        ? {}
        : {
            content: {
              role: 'model',
              parts: [{text: result.finalOutput}],
            },
          }),
      stateDelta,
    });
  }

  protected override async *runLiveImpl(
    context: InvocationContext,
  ): AsyncGenerator<Event, void, void> {
    void context;
    yield await Promise.reject(
      new Error('AcpAgent does not support ADK live runs'),
    );
  }

  private async *runPrompt(
    context: InvocationContext,
    readonlyContext: ReadonlyContext,
    remote: RemoteSession,
    prompt: acp.ContentBlock[],
  ): AsyncGenerator<Event, PromptRunResult, void> {
    let response: acp.PromptResponse | undefined;
    let finalOutput = '';
    let latestPlan: unknown;
    for await (const message of this.client.prompt(
      {sessionId: remote.id, prompt},
      readonlyContext,
      context.abortSignal,
    )) {
      if (message.kind === 'stop') {
        response = message.response;
        continue;
      }
      const event = this.mapUpdate(context, message);
      if (!event) {
        continue;
      }
      if (message.notification.update.sessionUpdate === 'agent_message_chunk') {
        finalOutput += visibleEventText(event);
      }
      const plan = event.actions.stateDelta[ACP_PLAN_STATE_KEY];
      if (plan !== undefined) {
        latestPlan = structuredClone(plan);
      }
      yield event;
    }
    if (!response) {
      throw new Error('ACP prompt completed without a stop response');
    }
    return {
      response,
      finalOutput,
      ...(latestPlan === undefined ? {} : {latestPlan}),
    };
  }

  private mapUpdate(
    context: InvocationContext,
    message: Extract<AcpPromptMessage, {kind: 'session_update'}>,
  ): Event | undefined {
    return mapAcpSessionUpdate({
      invocationId: context.invocationId,
      author: this.name,
      ...(context.branch === undefined ? {} : {branch: context.branch}),
      notification: message.notification,
      ...(this.logger === undefined ? {} : {logger: this.logger}),
    });
  }

  private sessionStateEvent(
    context: InvocationContext,
    remote: RemoteSession,
  ): Event {
    return createEvent({
      invocationId: context.invocationId,
      author: this.name,
      ...(context.branch === undefined ? {} : {branch: context.branch}),
      actions: createEventActions({
        stateDelta: structuredClone(remote.stateDelta),
      }),
    });
  }
}

/**
 * Starts an ACP subprocess, initializes it, and returns its ADK agent.
 */
export function createAcpAgent(config: AcpAgentConfig): Promise<AcpAgent> {
  return AcpAgent.create(config);
}

function instructionDependencies(
  config: AcpAgentConfig,
): Pick<AcpAgentDependencies, 'instruction' | 'globalInstruction'> {
  let instruction = config.instruction;
  if (
    instruction === undefined ||
    (typeof instruction === 'string' && instruction.trim() === '')
  ) {
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- compatibility alias
    instruction = config.systemInstructions?.trim();
  }
  return {
    ...(instruction === undefined ? {} : {instruction}),
    ...(config.globalInstruction === undefined
      ? {}
      : {globalInstruction: config.globalInstruction}),
  };
}

function promptForRemote(
  remote: RemoteSession,
  prompt: readonly acp.ContentBlock[],
): acp.ContentBlock[] {
  return remote.fresh
    ? prependInstructions(remote.firstPromptInstructions, prompt)
    : [...prompt];
}

function visibleEventText(event: Event): string {
  return (
    event.content?.parts
      ?.filter((part) => !part.thought && typeof part.text === 'string')
      .map((part) => part.text)
      .join('') ?? ''
  );
}

function normalizePromptError(error: unknown): unknown {
  const providerError =
    error instanceof acp.RequestError
      ? providerErrorFromWireData(error.data)
      : undefined;
  return providerError ?? error;
}

function normalizedOr(value: string | undefined, fallback: string): string {
  const normalized = value?.trim() ?? '';
  return normalized === '' ? fallback : normalized;
}

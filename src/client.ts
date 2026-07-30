import {spawn, type ChildProcessByStdio} from 'node:child_process';
import {Readable, Writable, type Stream} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';

import * as acp from '@agentclientprotocol/sdk';

import {emitDiagnostic, type DiagnosticLogger} from './logging.js';

const DEFAULT_CLIENT_NAME = 'adk-acpagent';
const DEFAULT_CLIENT_VERSION = 'dev';
const UPDATE_IDLE_MILLISECONDS = 20;
const FORCE_KILL_MILLISECONDS = 1_000;

/**
 * Raised when two prompt turns target the same ACP session concurrently.
 */
export class PromptAlreadyActiveError extends Error {
  constructor(readonly sessionId: string) {
    super(`ACP prompt already active for session ${JSON.stringify(sessionId)}`);
    this.name = 'PromptAlreadyActiveError';
  }
}

/**
 * Raised when the owned ACP subprocess exits unexpectedly.
 */
export class AcpProcessError extends Error {
  constructor(
    message: string,
    readonly exitCode: number | null,
    readonly signal: NodeJS.Signals | null,
  ) {
    super(message);
    this.name = 'AcpProcessError';
  }
}

/**
 * Stderr destination for the owned ACP subprocess.
 */
export type AcpStderr = 'ignore' | 'inherit' | 'pipe' | Stream;

/**
 * Low-level permission handler used at the ACP transport boundary.
 */
export type ProtocolPermissionHandler<TContext> = (
  request: acp.RequestPermissionRequest,
  context: TContext | undefined,
  signal: AbortSignal,
) => acp.RequestPermissionResponse | Promise<acp.RequestPermissionResponse>;

/**
 * Configuration for an owned ACP subprocess client.
 */
export interface AcpClientOptions<TContext = unknown> {
  readonly command: readonly [string, ...string[]];
  readonly workingDirectory?: string;
  readonly clientName?: string;
  readonly clientVersion?: string;
  readonly stderr?: AcpStderr;
  readonly logger?: DiagnosticLogger;
  readonly permissionHandler?: ProtocolPermissionHandler<TContext>;
}

/**
 * One message emitted during an ACP prompt turn.
 */
export type AcpPromptMessage =
  | {
      readonly kind: 'session_update';
      readonly notification: acp.SessionNotification;
    }
  | {
      readonly kind: 'stop';
      readonly response: acp.PromptResponse;
    };

interface ActivePrompt<TContext> {
  readonly context: TContext;
  readonly queue: AsyncQueue<AcpPromptMessage>;
  revision: number;
  settled: boolean;
}

type OwnedChild = ChildProcessByStdio<Writable, Readable, Readable | null>;

/**
 * Owns one ACP subprocess and a persistent stable ACP v1 client connection.
 */
export class AcpClient<TContext = unknown> {
  readonly initializeResponse: acp.InitializeResponse;

  private readonly activePrompts = new Map<string, ActivePrompt<TContext>>();
  private readonly child: OwnedChild;
  private readonly connection: acp.ClientConnection;
  private readonly logger: DiagnosticLogger | undefined;
  private readonly permissionHandler:
    ProtocolPermissionHandler<TContext> | undefined;
  private closePromise: Promise<void> | undefined;
  private closing = false;

  private constructor(
    child: OwnedChild,
    connection: acp.ClientConnection,
    initializeResponse: acp.InitializeResponse,
    options: AcpClientOptions<TContext>,
  ) {
    this.child = child;
    this.connection = connection;
    this.initializeResponse = initializeResponse;
    this.logger = options.logger;
    this.permissionHandler = options.permissionHandler;

    this.child.once('exit', (code, signal) => {
      this.handleProcessExit(code, signal);
    });
  }

  /**
   * Starts, connects, and initializes an ACP subprocess.
   */
  static async create<TContext = unknown>(
    options: AcpClientOptions<TContext>,
  ): Promise<AcpClient<TContext>> {
    const [binary, ...args] = options.command;
    if (binary.trim() === '') {
      throw new Error('ACP command binary is required');
    }

    emitDiagnostic(options.logger, {
      level: 'debug',
      component: 'acp.client',
      message: 'starting ACP subprocess',
      data: {
        binary,
        argumentCount: args.length,
        workingDirectory: options.workingDirectory ?? '',
      },
    });

    const stderr = options.stderr ?? 'ignore';
    const child = spawn(binary, args, {
      cwd: options.workingDirectory,
      stdio: ['pipe', 'pipe', stderr],
    }) as OwnedChild;

    try {
      await waitForSpawn(child);
    } catch (error) {
      throw new AcpProcessError(
        `failed to start ACP subprocess: ${errorMessage(error)}`,
        child.exitCode,
        child.signalCode,
      );
    }

    let client: AcpClient<TContext> | undefined;
    const app = acp
      .client({name: options.clientName ?? DEFAULT_CLIENT_NAME})
      .onNotification(acp.methods.client.session.update, ({params}) => {
        client?.dispatchSessionUpdate(params);
      })
      .onRequest(
        acp.methods.client.session.requestPermission,
        async ({params, signal}) =>
          (await client?.handlePermissionRequest(params, signal)) ??
          defaultPermissionResponse(params),
      );

    // Node and TypeScript 6 currently expose structurally different Web Stream
    // declarations. Both adapters still carry Uint8Array chunks at runtime.
    const output = Writable.toWeb(
      child.stdin,
    ) as unknown as WritableStream<Uint8Array>;
    const input = Readable.toWeb(
      child.stdout,
    ) as unknown as ReadableStream<Uint8Array>;
    const stream = acp.ndJsonStream(output, input);
    const connection = app.connect(stream);

    try {
      const initializeResponse = await connection.agent.request(
        acp.methods.agent.initialize,
        {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: {
            fs: {
              readTextFile: false,
              writeTextFile: false,
            },
            terminal: false,
            session: {
              configOptions: {
                boolean: {},
              },
            },
          },
          clientInfo: {
            name: options.clientName ?? DEFAULT_CLIENT_NAME,
            version: options.clientVersion ?? DEFAULT_CLIENT_VERSION,
          },
        },
      );
      if (initializeResponse.protocolVersion !== acp.PROTOCOL_VERSION) {
        throw new Error(
          `unsupported ACP protocol version ${String(initializeResponse.protocolVersion)}`,
        );
      }

      client = new AcpClient(child, connection, initializeResponse, options);
      emitDiagnostic(options.logger, {
        level: 'debug',
        component: 'acp.client',
        message: 'initialized ACP subprocess',
        data: {
          pid: child.pid,
          protocolVersion: initializeResponse.protocolVersion,
        },
      });
      return client;
    } catch (error) {
      connection.close(error);
      child.kill();
      throw error;
    }
  }

  /**
   * Sends a typed or extension request to the ACP agent.
   */
  request<Response>(
    method: string,
    params?: unknown,
    options?: acp.SendRequestOptions,
  ): Promise<Response> {
    return this.connection.agent.request<Response>(method, params, options);
  }

  /**
   * Sends a typed or extension notification to the ACP agent.
   */
  notify(method: string, params?: unknown): Promise<void> {
    return this.connection.agent.notify(method, params);
  }

  /**
   * Runs one prompt turn and yields ordered updates followed by its stop result.
   */
  async *prompt(
    request: acp.PromptRequest,
    context: TContext,
    signal?: AbortSignal,
  ): AsyncGenerator<AcpPromptMessage, void, void> {
    throwIfAborted(signal);
    const sessionId = request.sessionId;
    if (this.activePrompts.has(sessionId)) {
      throw new PromptAlreadyActiveError(sessionId);
    }

    const active: ActivePrompt<TContext> = {
      context,
      queue: new AsyncQueue<AcpPromptMessage>(),
      revision: 0,
      settled: false,
    };
    this.activePrompts.set(sessionId, active);
    emitDiagnostic(this.logger, {
      level: 'debug',
      component: 'acp.client',
      message: 'started ACP prompt',
      data: {
        sessionId,
        contentBlockCount: request.prompt.length,
      },
    });

    const cancel = () => {
      void this.notify(acp.methods.agent.session.cancel, {sessionId}).catch(
        () => undefined,
      );
    };
    signal?.addEventListener('abort', cancel, {once: true});

    const result = this.connection.agent.request(
      acp.methods.agent.session.prompt,
      request,
      signal ? {cancellationSignal: signal} : undefined,
    );
    void result.then(
      async (response) => {
        await waitForUpdateIdle(active);
        active.settled = true;
        active.queue.enqueue({kind: 'stop', response});
        active.queue.close();
      },
      async (error: unknown) => {
        const failure = await this.normalizePromptFailure(error);
        active.settled = true;
        active.queue.fail(failure);
      },
    );

    try {
      yield* active.queue;
    } finally {
      signal?.removeEventListener('abort', cancel);
      this.activePrompts.delete(sessionId);
      if (!active.settled) {
        cancel();
      }
      emitDiagnostic(this.logger, {
        level: 'debug',
        component: 'acp.client',
        message: 'finished ACP prompt',
        data: {sessionId},
      });
    }
  }

  /**
   * Idempotently closes the protocol connection and owned subprocess.
   */
  close(): Promise<void> {
    this.closePromise ??= this.closeOnce();
    return this.closePromise;
  }

  private async closeOnce(): Promise<void> {
    this.closing = true;
    this.failActivePrompts(new Error('ACP client closed'));
    this.connection.close();
    this.child.stdin.end();

    if (this.child.exitCode === null && this.child.signalCode === null) {
      this.child.kill('SIGTERM');
      const exited = waitForExit(this.child);
      const timedOut = delay(FORCE_KILL_MILLISECONDS, false, {ref: false});
      if (!(await Promise.race([exited.then(() => true), timedOut]))) {
        this.child.kill('SIGKILL');
        await exited;
      }
    }

    emitDiagnostic(this.logger, {
      level: 'debug',
      component: 'acp.client',
      message: 'closed ACP subprocess',
      data: {
        exitCode: this.child.exitCode,
        signal: this.child.signalCode,
      },
    });
  }

  private dispatchSessionUpdate(notification: acp.SessionNotification): void {
    const active = this.activePrompts.get(notification.sessionId);
    if (!active) {
      emitDiagnostic(this.logger, {
        level: 'debug',
        component: 'acp.client',
        message: 'ignored update for inactive ACP session',
        data: {
          sessionId: notification.sessionId,
          updateKind: sessionUpdateKind(notification),
        },
      });
      return;
    }

    active.revision += 1;
    active.queue.enqueue({kind: 'session_update', notification});
    emitDiagnostic(this.logger, {
      level: 'debug',
      component: 'acp.client',
      message: 'received ACP session update',
      data: {
        sessionId: notification.sessionId,
        updateKind: sessionUpdateKind(notification),
      },
    });
  }

  private async handlePermissionRequest(
    request: acp.RequestPermissionRequest,
    signal: AbortSignal,
  ): Promise<acp.RequestPermissionResponse> {
    const active = this.activePrompts.get(request.sessionId);
    emitDiagnostic(this.logger, {
      level: 'debug',
      component: 'acp.client',
      message: 'received ACP permission request',
      data: {
        sessionId: request.sessionId,
        optionCount: request.options.length,
        hasActivePrompt: active !== undefined,
      },
    });
    if (!this.permissionHandler) {
      return defaultPermissionResponse(request);
    }
    return this.permissionHandler(request, active?.context, signal);
  }

  private handleProcessExit(
    code: number | null,
    signal: NodeJS.Signals | null,
  ): void {
    if (this.closing) {
      return;
    }
    const error = new AcpProcessError(
      `ACP subprocess exited unexpectedly (code=${String(code)}, signal=${String(signal)})`,
      code,
      signal,
    );
    this.connection.close(error);
    this.failActivePrompts(error);
    emitDiagnostic(this.logger, {
      level: 'error',
      component: 'acp.client',
      message: 'ACP subprocess exited unexpectedly',
      data: {exitCode: code, signal},
    });
  }

  private failActivePrompts(error: unknown): void {
    for (const active of this.activePrompts.values()) {
      active.settled = true;
      active.queue.fail(error);
    }
  }

  private async normalizePromptFailure(error: unknown): Promise<Error> {
    if (error instanceof AcpProcessError) {
      return error;
    }
    if (!this.closing && this.connection.signal.aborted) {
      await Promise.race([waitForExit(this.child), delay(50)]);
      return new AcpProcessError(
        `ACP connection closed unexpectedly: ${errorMessage(error)}`,
        this.child.exitCode,
        this.child.signalCode,
      );
    }
    return toError(error);
  }
}

function defaultPermissionResponse(
  request: acp.RequestPermissionRequest,
): acp.RequestPermissionResponse {
  const reject = request.options.find(
    (option) =>
      option.kind === 'reject_once' || option.kind === 'reject_always',
  );
  return reject
    ? {outcome: {outcome: 'selected', optionId: reject.optionId}}
    : {outcome: {outcome: 'cancelled'}};
}

function sessionUpdateKind(notification: acp.SessionNotification): string {
  const update = notification.update as unknown;
  return typeof update === 'object' &&
    update !== null &&
    'sessionUpdate' in update &&
    typeof update.sessionUpdate === 'string'
    ? update.sessionUpdate
    : 'unknown';
}

async function waitForUpdateIdle<TContext>(
  active: ActivePrompt<TContext>,
): Promise<void> {
  for (;;) {
    const revision = active.revision;
    await delay(UPDATE_IDLE_MILLISECONDS);
    if (revision === active.revision) {
      return;
    }
  }
}

function waitForSpawn(child: OwnedChild): Promise<void> {
  return new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
}

function waitForExit(child: OwnedChild): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    child.once('exit', () => {
      resolve();
    });
  });
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new DOMException('The operation was aborted', 'AbortError');
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

class AsyncQueue<T> implements AsyncIterable<T>, AsyncIterator<T> {
  private readonly values: T[] = [];
  private readonly waiters: {
    resolve: (result: IteratorResult<T>) => void;
    reject: (error: Error) => void;
  }[] = [];
  private ended = false;
  private failure: Error | undefined;

  enqueue(value: T): void {
    if (this.ended) {
      return;
    }
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter.resolve({done: false, value});
    } else {
      this.values.push(value);
    }
  }

  close(): void {
    if (this.ended) {
      return;
    }
    this.ended = true;
    for (const waiter of this.waiters.splice(0)) {
      waiter.resolve({done: true, value: undefined});
    }
  }

  fail(error: unknown): void {
    if (this.ended) {
      return;
    }
    this.ended = true;
    const failure = toError(error);
    this.failure = failure;
    for (const waiter of this.waiters.splice(0)) {
      waiter.reject(failure);
    }
  }

  next(): Promise<IteratorResult<T>> {
    const value = this.values.shift();
    if (value !== undefined) {
      return Promise.resolve({done: false, value});
    }
    if (this.failure !== undefined) {
      return Promise.reject(this.failure);
    }
    if (this.ended) {
      return Promise.resolve({done: true, value: undefined});
    }
    return new Promise((resolve, reject) => {
      this.waiters.push({resolve, reject});
    });
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return this;
  }
}

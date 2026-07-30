import {fileURLToPath} from 'node:url';

import {afterEach, describe, expect, it} from 'vitest';

import {
  AcpClient,
  AcpProcessError,
  PromptAlreadyActiveError,
  type AcpClientOptions,
  type AcpPromptMessage,
  type DiagnosticRecord,
} from '../src/index.js';

const fixture = fileURLToPath(
  new URL('./fixtures/fake-acp-agent.mjs', import.meta.url),
);
const clients: AcpClient[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map(async (client) => client.close()));
});

async function createClient<TContext = unknown>(
  options: Omit<AcpClientOptions<TContext>, 'command'> & {
    command?: AcpClientOptions<TContext>['command'];
  } = {},
): Promise<AcpClient<TContext>> {
  const {command = [globalThis.process.execPath, fixture], ...clientOptions} =
    options;
  const client = await AcpClient.create<TContext>({
    command,
    ...clientOptions,
  });
  clients.push(client as AcpClient);
  return client;
}

function request(sessionId: string, text: string) {
  return {
    sessionId,
    prompt: [{type: 'text' as const, text}],
  };
}

async function collect(
  messages: AsyncIterable<AcpPromptMessage>,
): Promise<AcpPromptMessage[]> {
  const result: AcpPromptMessage[] = [];
  for await (const message of messages) {
    result.push(message);
  }
  return result;
}

describe('AcpClient', () => {
  it('initializes, streams ordered updates, and closes idempotently', async () => {
    const client = await createClient();

    expect(client.initializeResponse.protocolVersion).toBe(1);
    const messages = await collect(client.prompt(request('s1', 'hello'), {}));

    expect(messages).toHaveLength(2);
    expect(messages[0]?.kind).toBe('session_update');
    if (messages[0]?.kind === 'session_update') {
      expect(messages[0].notification.sessionId).toBe('s1');
    }
    expect(messages[1]?.kind).toBe('stop');
    if (messages[1]?.kind === 'stop') {
      expect(messages[1].response.stopReason).toBe('end_turn');
    }

    await expect(
      Promise.all([client.close(), client.close()]),
    ).resolves.toEqual([undefined, undefined]);
  });

  it('keeps diagnostics structural and redacts prompt content', async () => {
    const records: DiagnosticRecord[] = [];
    const client = await createClient({
      logger: (record) => records.push(record),
    });

    await collect(client.prompt(request('secret-session', 'TOP SECRET'), {}));

    expect(JSON.stringify(records)).not.toContain('TOP SECRET');
    expect(records).toContainEqual({
      level: 'debug',
      component: 'acp.client',
      message: 'started ACP prompt',
      data: {
        sessionId: 'secret-session',
        contentBlockCount: 1,
      },
    });
  });

  it('routes permission requests to the active prompt context', async () => {
    const seen: unknown[] = [];
    const client = await createClient<{name: string}>({
      permissionHandler: (permission, context) => {
        seen.push(context, permission.toolCall.toolCallId);
        return {
          outcome: {outcome: 'selected', optionId: 'allow_once'},
        };
      },
    });

    const messages = await collect(
      client.prompt(request('permission-session', 'permission'), {
        name: 'invocation',
      }),
    );

    expect(seen).toEqual([{name: 'invocation'}, 'tool-1']);
    expect(JSON.stringify(messages)).toContain('permission:allow_once');
  });

  it('defaults permission requests to an offered rejection', async () => {
    const client = await createClient();

    const messages = await collect(
      client.prompt(request('permission-default', 'permission'), {}),
    );

    expect(JSON.stringify(messages)).toContain('permission:reject_once');
  });

  it('cancels a permission request when no rejection is offered', async () => {
    const client = await createClient();

    const messages = await collect(
      client.prompt(request('permission-cancel', 'permission-no-reject'), {}),
    );

    expect(JSON.stringify(messages)).toContain('permission:cancelled');
  });

  it('supports extension requests and notifications', async () => {
    const records: DiagnosticRecord[] = [];
    const client = await createClient({
      logger: (record) => records.push(record),
    });

    await expect(
      client.request<{value: string}>('test/echo', {value: 'round trip'}),
    ).resolves.toEqual({value: 'round trip'});
    await client.request('test/inactive-update', {sessionId: 'inactive'});
    await client.notify('test/notification', {sessionId: 'also-inactive'});
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(
      records.filter(
        (record) =>
          record.message === 'ignored update for inactive ACP session',
      ),
    ).toHaveLength(2);
  });

  it('waits for updates that arrive immediately after the prompt response', async () => {
    const client = await createClient();

    const messages = await collect(
      client.prompt(request('late', 'slow-updates'), {}),
    );

    expect(JSON.stringify(messages)).toContain('first');
    expect(JSON.stringify(messages)).toContain('second');
    expect(messages.at(-1)?.kind).toBe('stop');
  });

  it('buffers multiple updates without reordering them', async () => {
    const client = await createClient();

    const messages = await collect(
      client.prompt(request('buffered', 'multiple-updates'), {}),
    );
    const text = JSON.stringify(messages);

    expect(text.indexOf('first')).toBeLessThan(text.indexOf('second'));
  });

  it('allows different sessions concurrently', async () => {
    const client = await createClient();

    const [first, second] = await Promise.all([
      collect(client.prompt(request('a', 'first'), {})),
      collect(client.prompt(request('b', 'second'), {})),
    ]);

    expect(JSON.stringify(first)).toContain('first');
    expect(JSON.stringify(second)).toContain('second');
  });

  it('rejects a second prompt for the same active session', async () => {
    const client = await createClient();
    const abort = new AbortController();
    const first = client.prompt(request('held', 'wait'), {}, abort.signal);
    const pendingFirst = first.next();
    await new Promise((resolve) => setTimeout(resolve, 10));

    const second = client.prompt(request('held', 'second'), {});
    await expect(second.next()).rejects.toEqual(
      new PromptAlreadyActiveError('held'),
    );

    abort.abort();
    const firstResult = await pendingFirst;
    expect(firstResult.done).toBe(false);
    if (!firstResult.done) {
      expect(firstResult.value.kind).toBe('stop');
      if (firstResult.value.kind === 'stop') {
        expect(firstResult.value.response.stopReason).toBe('cancelled');
      }
    }
    await first.return();
  });

  it('cancels an unfinished prompt when its consumer returns', async () => {
    const client = await createClient();
    const prompt = client.prompt(request('returned', 'update-wait'), {});

    const update = await prompt.next();
    expect(update.value?.kind).toBe('session_update');
    await prompt.return();

    await expect(
      collect(client.prompt(request('returned', 'after-return'), {})),
    ).resolves.toEqual(expect.any(Array));
  });

  it('rejects a prompt when the subprocess exits', async () => {
    const client = await createClient();

    const failure = collect(
      client.prompt(request('exit-session', 'exit'), {}),
    ).catch((error: unknown) => error);

    const error = await failure;
    expect(error).toBeInstanceOf(AcpProcessError);
    if (error instanceof AcpProcessError) {
      expect(error.exitCode).toBe(17);
    }

    await expect(
      collect(client.prompt(request('after-exit', 'hello'), {})),
    ).rejects.toBeInstanceOf(AcpProcessError);
  });

  it('rejects unsupported protocol versions and stops the child', async () => {
    await expect(
      AcpClient.create({
        command: [globalThis.process.execPath, fixture, 'bad-version'],
      }),
    ).rejects.toThrow('unsupported ACP protocol version 0');
  });

  it('handles permission traffic during initialization', async () => {
    const client = await createClient({
      command: [globalThis.process.execPath, fixture, 'permission-before-init'],
    });

    expect(client.initializeResponse.protocolVersion).toBe(1);
  });

  it('rejects an active prompt when the client closes', async () => {
    const client = await createClient();
    const pending = client
      .prompt(request('closing', 'wait'), {})
      .next()
      .catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 10));

    await client.close();
    const error = await pending;
    expect(error).toBeInstanceOf(Error);
    if (error instanceof Error) {
      expect(error.message).toBe('ACP client closed');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  });

  it('force-kills an agent that ignores graceful termination', async () => {
    const records: DiagnosticRecord[] = [];
    const client = await createClient({
      command: [globalThis.process.execPath, fixture, 'ignore-term'],
      logger: (record) => records.push(record),
    });

    await client.close();

    expect(records.at(-1)?.data?.signal).toBe('SIGKILL');
  });

  it('reports subprocess spawn failures', async () => {
    await expect(
      AcpClient.create({command: ['/definitely/missing/acp-agent']}),
    ).rejects.toThrow('failed to start ACP subprocess');
  });

  it('rejects empty command binaries', async () => {
    await expect(AcpClient.create({command: ['   ']})).rejects.toThrow(
      'ACP command binary is required',
    );
  });

  it('rejects an already-aborted prompt before sending it', async () => {
    const client = await createClient();
    const abort = new AbortController();
    abort.abort(new Error('stop now'));

    await expect(
      client.prompt(request('aborted', 'never sent'), {}, abort.signal).next(),
    ).rejects.toThrow('stop now');
  });

  it('normalizes non-Error abort reasons', async () => {
    const client = await createClient();
    const abort = new AbortController();
    abort.abort('stop');

    await expect(
      client
        .prompt(request('aborted-value', 'never sent'), {}, abort.signal)
        .next(),
    ).rejects.toMatchObject({name: 'AbortError'});
  });
});

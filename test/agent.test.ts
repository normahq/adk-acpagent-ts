import {fileURLToPath} from 'node:url';

import {
  InMemoryRunner,
  InvocationContext,
  PluginManager,
  createSession,
  isBaseAgent,
  type Event,
} from '@google/adk';
import {afterEach, describe, expect, it, vi} from 'vitest';

import {
  ACP_SESSION_STATE_KEY,
  AcpProviderError,
  booleanSessionConfig,
  createAcpAgent,
  selectSessionConfig,
  type AcpAgent,
} from '../src/index.js';

const fixture = fileURLToPath(
  new URL('./fixtures/fake-acp-agent.mjs', import.meta.url),
);
const agents: AcpAgent[] = [];

afterEach(async () => {
  await Promise.all(agents.splice(0).map(async (agent) => agent.close()));
});

async function createAgent(
  overrides: Partial<Parameters<typeof createAcpAgent>[0]> = {},
): Promise<AcpAgent> {
  const agent = await createAcpAgent({
    command: [globalThis.process.execPath, fixture],
    workingDirectory: globalThis.process.cwd(),
    ...overrides,
  });
  agents.push(agent);
  return agent;
}

async function collect(values: AsyncIterable<Event>): Promise<Event[]> {
  const events: Event[] = [];
  for await (const event of values) {
    events.push(event);
  }
  return events;
}

function finalEvent(events: readonly Event[]): Event {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.turnComplete) {
      return event;
    }
  }
  throw new Error('missing turn-complete event');
}

describe('AcpAgent', () => {
  it('is an official BaseAgent and runs an instructed ACP turn', async () => {
    const agent = await createAgent({
      name: 'coding_agent',
      description: ' Coding helper ',
      globalInstruction: 'Global policy',
      instruction: 'Local policy',
      reasoningEffort: 'high',
      outputKey: 'answer',
    });
    const runner = new InMemoryRunner({agent});

    const events = await collect(
      runner.runEphemeral({
        userId: 'user-1',
        newMessage: {parts: [{text: 'hello'}]},
      }),
    );
    const streamed = events.find(
      (event) => event.partial && event.author === 'coding_agent',
    );
    const completed = finalEvent(events);
    const expected = 'Global policy\n\nLocal policy\n\nUser message:\nhello';

    expect(isBaseAgent(agent)).toBe(true);
    expect(agent.name).toBe('coding_agent');
    expect(agent.description).toBe('Coding helper');
    expect(streamed?.content?.parts).toEqual([{text: expected}]);
    expect(completed).toMatchObject({
      author: 'coding_agent',
      content: {role: 'model', parts: [{text: expected}]},
      finishReason: 'STOP',
      usageMetadata: {
        promptTokenCount: 1,
        candidatesTokenCount: 1,
        totalTokenCount: 2,
      },
      actions: {
        stateDelta: {
          [ACP_SESSION_STATE_KEY]: {
            session_id: 'fake-session-1',
            meta: {
              codex: {
                baseInstructions: 'Global policy',
                developerInstructions: 'Local policy',
                config: {model_reasoning_effort: 'high'},
              },
            },
          },
          answer: expected,
        },
      },
      turnComplete: true,
    });
    await expect(Promise.all([agent.close(), agent.close()])).resolves.toEqual([
      undefined,
      undefined,
    ]);
  });

  it('routes permission handling through the active ADK context', async () => {
    const permissionHandler = vi.fn(
      (context: {sessionId: string}, request: {toolCall: {id: string}}) => {
        expect(context.sessionId).toBeTruthy();
        expect(request.toolCall.id).toBe('tool-1');
        return {outcome: 'selected' as const, optionId: 'allow_once'};
      },
    );
    const agent = await createAgent({
      permissionHandler,
    });
    const runner = new InMemoryRunner({agent});

    const events = await collect(
      runner.runEphemeral({
        userId: 'user-2',
        newMessage: {parts: [{text: 'permission'}]},
      }),
    );

    expect(permissionHandler).toHaveBeenCalledOnce();
    expect(finalEvent(events).content?.parts).toEqual([
      {text: 'permission:allow_once'},
    ]);
  });

  it('applies session config over real NDJSON requests', async () => {
    const agent = await createAgent({
      command: [globalThis.process.execPath, fixture, 'config'],
      sessionConfig: [
        selectSessionConfig('model', 'large'),
        booleanSessionConfig('thinking', true),
      ],
    });
    const events = await collect(
      new InMemoryRunner({agent}).runEphemeral({
        userId: 'user-config',
        newMessage: {parts: [{text: 'configured'}]},
      }),
    );

    expect(
      finalEvent(events).actions.stateDelta[ACP_SESSION_STATE_KEY],
    ).toEqual({
      session_id: 'fake-session-1',
      config_values: [
        {id: 'model', value: 'large'},
        {id: 'thinking', type: 'boolean', value: true},
      ],
    });
  });

  it('uses the protocol safe default when no permission handler exists', async () => {
    const agent = await createAgent();
    const runner = new InMemoryRunner({agent});

    const events = await collect(
      runner.runEphemeral({
        userId: 'user-3',
        newMessage: {parts: [{text: 'permission'}]},
      }),
    );

    expect(finalEvent(events).content?.parts).toEqual([
      {text: 'permission:reject_once'},
    ]);
  });

  it('recovers a stale ACP prompt binding through session/resume', async () => {
    const agent = await createAgent();
    const runner = new InMemoryRunner({agent});

    const events = await collect(
      runner.runEphemeral({
        userId: 'user-4',
        newMessage: {parts: [{text: 'stale'}]},
      }),
    );

    expect(
      events.filter(
        (event) =>
          ACP_SESSION_STATE_KEY in event.actions.stateDelta &&
          !event.turnComplete,
      ),
    ).toHaveLength(2);
    expect(finalEvent(events).content?.parts).toEqual([{text: 'stale'}]);
  });

  it('maps plan state into streamed and final events', async () => {
    const agent = await createAgent();
    const events = await collect(
      new InMemoryRunner({agent}).runEphemeral({
        userId: 'user-plan',
        newMessage: {parts: [{text: 'plan'}]},
      }),
    );

    expect(finalEvent(events)).toMatchObject({
      content: {parts: [{text: 'plan complete'}]},
      actions: {
        stateDelta: {
          acp_plan: {
            entries: [
              {
                content: 'Complete work',
                status: 'completed',
                priority: 'high',
              },
            ],
          },
        },
      },
    });
  });

  it('ignores extensible updates without leaking their payload', async () => {
    const diagnostics: unknown[] = [];
    const agent = await createAgent({
      logger: (record) => diagnostics.push(record),
    });
    const events = await collect(
      new InMemoryRunner({agent}).runEphemeral({
        userId: 'user-extension',
        newMessage: {parts: [{text: 'ignored-update'}]},
      }),
    );
    const malformedEvents = await collect(
      new InMemoryRunner({agent}).runEphemeral({
        userId: 'user-malformed',
        newMessage: {parts: [{text: 'malformed-update'}]},
      }),
    );

    expect(finalEvent(events).content?.parts).toEqual([{text: 'visible'}]);
    expect(finalEvent(malformedEvents).content?.parts).toEqual([
      {text: 'survived'},
    ]);
    expect(JSON.stringify(diagnostics)).not.toContain('not logged');
  });

  it('surfaces structured JSON-RPC provider failures as public errors', async () => {
    const agent = await createAgent();
    const runner = new InMemoryRunner({agent});

    const run = collect(
      runner.runEphemeral({
        userId: 'user-5',
        newMessage: {parts: [{text: 'provider-error'}]},
      }),
    );

    await expect(run).rejects.toMatchObject({
      name: 'AcpProviderError',
      kind: 'quota_exceeded',
      providerMessage: 'test quota exhausted',
      retryable: false,
    });
    await expect(run).rejects.toBeInstanceOf(AcpProviderError);
  });

  it('normalizes a provider failure from the recovery retry', async () => {
    const agent = await createAgent();
    const run = collect(
      new InMemoryRunner({agent}).runEphemeral({
        userId: 'user-retry-failure',
        newMessage: {parts: [{text: 'stale-provider-error'}]},
      }),
    );

    await expect(run).rejects.toBeInstanceOf(AcpProviderError);
  });

  it('maps terminal prompt metadata when no visible output exists', async () => {
    const agent = await createAgent();
    const runner = new InMemoryRunner({agent});

    const events = await collect(
      runner.runEphemeral({
        userId: 'user-6',
        newMessage: {parts: [{text: 'terminal-meta-error'}]},
      }),
    );

    expect(finalEvent(events)).toMatchObject({
      errorCode: 'provider_failed',
      errorMessage: 'terminal provider failure',
      turnComplete: true,
    });
  });

  it('lets BaseAgent own before and after callback behavior', async () => {
    const beforeAgentCallback = vi.fn(
      (callbackContext: {sessionId: string}) => {
        expect(callbackContext.sessionId).toBeTruthy();
        return {role: 'model', parts: [{text: 'short circuit'}]};
      },
    );
    const skipped = await createAgent({beforeAgentCallback});
    const skippedEvents = await collect(
      new InMemoryRunner({agent: skipped}).runEphemeral({
        userId: 'user-7',
        newMessage: {parts: [{text: 'not sent'}]},
      }),
    );

    expect(beforeAgentCallback).toHaveBeenCalledOnce();
    expect(skippedEvents.at(-1)?.content?.parts).toEqual([
      {text: 'short circuit'},
    ]);

    const afterAgentCallback = vi.fn(() => ({
      role: 'model',
      parts: [{text: 'after override'}],
    }));
    const completed = await createAgent({afterAgentCallback});
    const completedEvents = await collect(
      new InMemoryRunner({agent: completed}).runEphemeral({
        userId: 'user-8',
        newMessage: {parts: [{text: 'sent'}]},
      }),
    );

    expect(afterAgentCallback).toHaveBeenCalledOnce();
    expect(completedEvents.at(-1)?.content?.parts).toEqual([
      {text: 'after override'},
    ]);
  });

  it('rejects ADK live execution explicitly', async () => {
    const agent = await createAgent();
    const context = new InvocationContext({
      invocationId: 'live-invocation',
      agent,
      userContent: {parts: [{text: 'hello'}]},
      session: createSession({
        id: 'live-session',
        appName: 'test',
        userId: 'user',
      }),
      pluginManager: new PluginManager(),
    });

    await expect(agent.runLive(context).next()).rejects.toThrow(
      'AcpAgent does not support ADK live runs',
    );
  });

  it('supports default identity and deprecated system instructions', async () => {
    const agent = await createAgent({
      systemInstructions: 'Legacy instruction',
    });
    const events = await collect(
      new InMemoryRunner({agent}).runEphemeral({
        userId: 'user-9',
        newMessage: {parts: [{text: 'hello'}]},
      }),
    );

    expect(agent.name).toBe('ACPAgent');
    expect(agent.description).toBe('ACP coding agent exposed through ADK');
    expect(finalEvent(events).content?.parts).toEqual([
      {text: 'Legacy instruction\n\nUser message:\nhello'},
    ]);
  });

  it('closes the subprocess when BaseAgent validation fails', async () => {
    await expect(
      createAcpAgent({
        command: [globalThis.process.execPath, fixture],
        name: 'invalid name',
      }),
    ).rejects.toThrow('Found invalid agent name');
  });
});

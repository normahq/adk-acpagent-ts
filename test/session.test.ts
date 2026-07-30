import {resolve} from 'node:path';

import * as acp from '@agentclientprotocol/sdk';
import {describe, expect, it} from 'vitest';

import {
  ACP_PLAN_STATE_KEY,
  ACP_SESSION_STATE_KEY,
  AcpSessionManager,
  booleanSessionConfig,
  buildFinalStateDelta,
  buildSessionState,
  resolveSessionConfig,
  selectSessionConfig,
  type ResolvedInstructions,
  type SessionRpcClient,
} from '../src/index.js';

interface RpcCall {
  readonly method: string;
  readonly params: unknown;
  readonly options: acp.SendRequestOptions | undefined;
}

function rpcClient(
  handler: (call: RpcCall) => unknown,
  supportsResume = true,
): SessionRpcClient & {calls: RpcCall[]} {
  const calls: RpcCall[] = [];
  return {
    calls,
    initializeResponse: {
      protocolVersion: 1,
      agentCapabilities: {
        sessionCapabilities: supportsResume ? {resume: {}} : {},
      },
    },
    request<Response>(
      method: string,
      params?: unknown,
      options?: acp.SendRequestOptions,
    ): Promise<Response> {
      const call = {method, params, options};
      calls.push(call);
      return Promise.resolve(handler(call)).then((value) => value as Response);
    },
  };
}

const instructions: ResolvedInstructions = {
  globalInstruction: 'global',
  instruction: 'local',
  combined: 'global\n\nlocal',
};

const modelOption = (currentValue: string): acp.SessionConfigOption => ({
  type: 'select',
  id: 'model',
  name: 'Model',
  currentValue,
  options: [{value: 'new', name: 'New'}],
});

const booleanOption = (currentValue: boolean): acp.SessionConfigOption => ({
  type: 'boolean',
  id: 'fast',
  name: 'Fast',
  currentValue,
});

describe('resolveSessionConfig', () => {
  it('normalizes defaults, merges state overrides, and adds reasoning metadata', async () => {
    const state = {
      cwd: ' . ',
      acp_session: {
        session_id: ' session-1 ',
        meta: {provider: 'codex'},
        config_values: [
          {id: 'model', value: 'state-model'},
          {id: 'fast', type: 'boolean', value: false},
        ],
      },
    };
    const result = await resolveSessionConfig(state, {
      workingDirectory: '/unused',
      configValues: [
        selectSessionConfig('model', 'default-model'),
        selectSessionConfig('mode', 'code'),
        selectSessionConfig(' ', 'ignored'),
      ],
      reasoningEffort: ' high ',
    });

    expect(result).toEqual({
      sessionId: 'session-1',
      cwd: resolve('.'),
      metadata: {
        provider: 'codex',
        codex: {config: {model_reasoning_effort: 'high'}},
      },
      configValues: [
        selectSessionConfig('model', 'state-model'),
        selectSessionConfig('mode', 'code'),
        booleanSessionConfig('fast', false),
      ],
    });
    expect(state.acp_session.meta).toEqual({provider: 'codex'});
  });

  it('normalizes blank and boolean default values', async () => {
    await expect(
      resolveSessionConfig(
        {},
        {
          workingDirectory: '.',
          configValues: [
            selectSessionConfig(' model ', ' value '),
            selectSessionConfig('empty', ' '),
            booleanSessionConfig(' enabled ', true),
          ],
        },
      ),
    ).resolves.toMatchObject({
      configValues: [
        selectSessionConfig('model', 'value'),
        booleanSessionConfig('enabled', true),
      ],
      metadata: {},
    });
  });

  it.each([
    [{cwd: 1}, 'cwd must be a string'],
    [{acp_session: 'bad'}, 'acp_session must be an object'],
    [{acp_session: []}, 'acp_session must be an object'],
    [{acp_session: {meta: 1}}, 'acp_session.meta must be an object'],
    [{acp_session: {session_id: 1}}, 'session_id must be a string'],
    [{acp_session: {config_values: {}}}, 'must be an array'],
    [{acp_session: {config_values: ['bad']}}, 'array of objects'],
    [{acp_session: {config_values: [{}]}}, 'missing "id"'],
    [{acp_session: {config_values: [{id: 1, value: 'x'}]}}, 'id" must be'],
    [{acp_session: {config_values: [{id: 'x'}]}}, 'missing "value"'],
    [
      {
        acp_session: {
          config_values: [{id: 'x', type: 'boolean', value: 'yes'}],
        },
      },
      'boolean value',
    ],
    [{acp_session: {config_values: [{id: 'x', value: true}]}}, 'string value'],
  ])('rejects malformed state %#', async (state, message) => {
    await expect(
      resolveSessionConfig(state, {workingDirectory: '.'}),
    ).rejects.toThrow(message);
  });

  it('rejects empty, missing, and non-directory working directories', async () => {
    await expect(
      resolveSessionConfig({}, {workingDirectory: ' '}),
    ).rejects.toThrow('cwd is empty');
    await expect(
      resolveSessionConfig({}, {workingDirectory: './definitely-missing-dir'}),
    ).rejects.toThrow('cannot access ACP session cwd');
    await expect(
      resolveSessionConfig({}, {workingDirectory: './package.json'}),
    ).rejects.toThrow('is not a directory');
  });
});

describe('AcpSessionManager', () => {
  it('reuses a state-bound session without issuing lifecycle RPCs', async () => {
    const client = rpcClient(() => {
      throw new Error('unexpected RPC');
    });
    const manager = new AcpSessionManager(client, {workingDirectory: '.'});

    const session = await manager.ensure({
      acp_session: {
        session_id: 'existing',
        meta: {keep: true},
        config_values: [{id: 'model', value: 'saved'}],
      },
    });

    expect(client.calls).toEqual([]);
    expect(session).toMatchObject({
      id: 'existing',
      fresh: false,
      resumed: false,
      firstPromptInstructions: '',
      stateDelta: {
        acp_session: {
          session_id: 'existing',
          meta: {keep: true},
          config_values: [{id: 'model', value: 'saved'}],
        },
      },
    });
  });

  it('creates a session and applies select, boolean, and mode settings in order', async () => {
    const client = rpcClient(({method, params}) => {
      if (method === acp.methods.agent.session.new) {
        return {
          sessionId: 'new-session',
          configOptions: [modelOption('old'), booleanOption(false)],
          modes: {
            currentModeId: 'code',
            availableModes: [{id: 'code', name: 'Code'}],
          },
        } satisfies acp.NewSessionResponse;
      }
      if (method === acp.methods.agent.session.setConfigOption) {
        const request = params as acp.SetSessionConfigOptionRequest;
        return {
          configOptions:
            request.configId === 'model'
              ? [modelOption('new'), booleanOption(false)]
              : [modelOption('new'), booleanOption(true)],
        } satisfies acp.SetSessionConfigOptionResponse;
      }
      if (method === acp.methods.agent.session.setMode) {
        return {} satisfies acp.SetSessionModeResponse;
      }
      throw new Error(`unexpected method ${method}`);
    });
    const abort = new AbortController();
    const manager = new AcpSessionManager(client, {
      workingDirectory: '.',
      mcpServers: [{name: 'tools', command: 'node', args: [], env: []}],
      configValues: [
        selectSessionConfig('model', 'new'),
        booleanSessionConfig('fast', true),
        selectSessionConfig('mode', 'ask'),
      ],
      reasoningEffort: 'high',
    });

    const session = await manager.ensure({}, instructions, abort.signal);

    expect(client.calls.map(({method}) => method)).toEqual([
      'session/new',
      'session/set_config_option',
      'session/set_config_option',
      'session/set_mode',
    ]);
    expect(client.calls[0]?.params).toMatchObject({
      cwd: resolve('.'),
      mcpServers: [{name: 'tools'}],
      _meta: {
        codex: {
          baseInstructions: 'global',
          developerInstructions: 'local',
          config: {model_reasoning_effort: 'high'},
        },
      },
    });
    expect(
      client.calls.every(
        ({options}) => options?.cancellationSignal === abort.signal,
      ),
    ).toBe(true);
    expect(session).toMatchObject({
      id: 'new-session',
      fresh: true,
      resumed: false,
      firstPromptInstructions: 'global\n\nlocal',
      configValues: [
        selectSessionConfig('model', 'new'),
        booleanSessionConfig('fast', true),
        selectSessionConfig('mode', 'ask'),
      ],
    });
  });

  it('continues when config methods are unavailable and ignores absent options', async () => {
    const client = rpcClient(({method}) => {
      if (method === 'session/new') {
        return {
          sessionId: 'limited',
          configOptions: [modelOption('old')],
          modes: {
            currentModeId: 'code',
            availableModes: [{id: 'code', name: 'Code'}],
          },
        };
      }
      throw new acp.RequestError(-32601, 'method not found');
    });
    const manager = new AcpSessionManager(client, {
      workingDirectory: '.',
      configValues: [
        selectSessionConfig('model', 'new'),
        selectSessionConfig('missing', 'value'),
        selectSessionConfig('mode', 'ask'),
      ],
    });

    const session = await manager.ensure({});

    expect(session.configValues).toEqual([
      selectSessionConfig('model', 'old'),
      selectSessionConfig('mode', 'code'),
    ]);
  });

  it('rejects option type mismatches and empty returned session IDs', async () => {
    const mismatch = new AcpSessionManager(
      rpcClient(() => ({
        sessionId: 'mismatch',
        configOptions: [booleanOption(false)],
      })),
      {
        workingDirectory: '.',
        configValues: [selectSessionConfig('fast', 'yes')],
      },
    );
    await expect(mismatch.ensure({})).rejects.toThrow(
      'requires a boolean value',
    );

    const empty = new AcpSessionManager(
      rpcClient(() => ({sessionId: ' '})),
      {workingDirectory: '.'},
    );
    await expect(empty.ensure({})).rejects.toThrow('empty session ID');
  });

  it('resumes a failed bound session and reapplies configuration', async () => {
    const client = rpcClient(({method}) => {
      if (method === 'session/resume') {
        return {
          configOptions: [modelOption('saved')],
        } satisfies acp.ResumeSessionResponse;
      }
      if (method === 'session/set_config_option') {
        return {
          configOptions: [modelOption('new')],
        } satisfies acp.SetSessionConfigOptionResponse;
      }
      throw new Error(`unexpected ${method}`);
    });
    const manager = new AcpSessionManager(client, {
      workingDirectory: '.',
      configValues: [selectSessionConfig('model', 'new')],
    });

    const session = await manager.recover(
      {acp_session: {session_id: 'resume-me'}},
      new Error('stale prompt'),
    );

    expect(client.calls.map(({method}) => method)).toEqual([
      'session/resume',
      'session/set_config_option',
    ]);
    expect(session).toMatchObject({
      id: 'resume-me',
      fresh: false,
      resumed: true,
      configValues: [selectSessionConfig('model', 'new')],
    });
  });

  it('reuses an already-active session reported by resume', async () => {
    const client = rpcClient(() => {
      throw new acp.RequestError(-32000, 'session already exists');
    });
    const manager = new AcpSessionManager(client, {workingDirectory: '.'});

    await expect(
      manager.recover(
        {acp_session: {session_id: 'active'}},
        new Error('prompt'),
      ),
    ).resolves.toMatchObject({id: 'active', fresh: false, resumed: false});
  });

  it.each([
    new acp.RequestError(-32000, 'session not found'),
    new acp.RequestError(-32000, 'resume failed', {
      reason: 'invalid thread id',
    }),
  ])('replaces stale sessions after resume error %#', async (resumeError) => {
    const client = rpcClient(({method}) => {
      if (method === 'session/resume') {
        throw resumeError;
      }
      return {sessionId: 'replacement'};
    });
    const manager = new AcpSessionManager(client, {workingDirectory: '.'});

    const session = await manager.recover(
      {acp_session: {session_id: 'stale'}},
      new Error('prompt'),
      instructions,
    );

    expect(session).toMatchObject({
      id: 'replacement',
      fresh: true,
      firstPromptInstructions: 'global\n\nlocal',
    });
  });

  it('creates a new session when resume is unsupported', async () => {
    const client = rpcClient(() => ({sessionId: 'replacement'}), false);
    const manager = new AcpSessionManager(client, {workingDirectory: '.'});

    await expect(
      manager.recover({acp_session: {session_id: 'old'}}, new Error('prompt')),
    ).resolves.toMatchObject({id: 'replacement', fresh: true});
    expect(client.calls[0]?.method).toBe('session/new');
  });

  it('wraps unexpected resume and replacement failures', async () => {
    const resumeFailure = new AcpSessionManager(
      rpcClient(() => {
        throw new acp.RequestError(-32000, 'permission denied');
      }),
      {workingDirectory: '.'},
    );
    await expect(
      resumeFailure.recover(
        {acp_session: {session_id: 'old'}},
        new Error('prompt'),
      ),
    ).rejects.toThrow('resume ACP session');

    const replacementFailure = new AcpSessionManager(
      rpcClient(() => {
        throw new Error('new failed');
      }, false),
      {workingDirectory: '.'},
    );
    await expect(
      replacementFailure.recover({}, new Error('prompt failed')),
    ).rejects.toThrow('recover ACP session after prompt failure');
  });
});

describe('state delta helpers', () => {
  it('serializes bindings, plan snapshots, and final output immutably', () => {
    const metadata = {nested: {value: true}};
    const session = {
      id: 'session-1',
      metadata,
      configValues: [
        selectSessionConfig('model', 'new'),
        booleanSessionConfig('fast', false),
      ],
    };
    const plan = {entries: [{content: 'work'}]};

    expect(
      buildSessionState(session.id, metadata, session.configValues),
    ).toEqual({
      session_id: 'session-1',
      meta: metadata,
      config_values: [
        {id: 'model', value: 'new'},
        {id: 'fast', type: 'boolean', value: false},
      ],
    });
    const delta = buildFinalStateDelta(session, {
      plan,
      outputKey: ' result ',
      output: 'done',
    });
    expect(delta).toEqual({
      [ACP_SESSION_STATE_KEY]: {
        session_id: 'session-1',
        meta: metadata,
        config_values: [
          {id: 'model', value: 'new'},
          {id: 'fast', type: 'boolean', value: false},
        ],
      },
      [ACP_PLAN_STATE_KEY]: plan,
      result: 'done',
    });
    expect(delta[ACP_PLAN_STATE_KEY]).not.toBe(plan);
  });

  it('omits empty optional state', () => {
    expect(
      buildFinalStateDelta(
        {id: 'session', metadata: {}, configValues: []},
        {outputKey: ' ', output: 'ignored'},
      ),
    ).toEqual({acp_session: {session_id: 'session'}});
  });

  it('rejects invalid durable bindings', () => {
    expect(() => buildSessionState(' ', {}, [])).toThrow(
      'session ID is required',
    );
    expect(() => buildSessionState('session', {value: 1n}, [])).toThrow(
      'JSON-serializable',
    );
  });
});

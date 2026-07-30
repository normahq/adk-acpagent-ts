import type {ReadonlyContext} from '@google/adk';
import {describe, expect, it} from 'vitest';

import {
  buildSessionMetadata,
  interpolateInstruction,
  resolveInstructions,
  type ResolvedInstructions,
} from '../src/index.js';

function context(
  state: Record<string, unknown> = {},
  loadArtifact?: (filename: string) => Promise<unknown>,
): ReadonlyContext {
  const artifactService =
    loadArtifact === undefined
      ? undefined
      : {
          loadArtifact: ({filename}: {filename: string}) =>
            loadArtifact(filename),
        };
  return {
    state: {toRecord: () => state},
    invocationContext: {artifactService},
  } as unknown as ReadonlyContext;
}

const emptyInstructions: ResolvedInstructions = {
  globalInstruction: '',
  instruction: '',
  combined: '',
};

describe('interpolateInstruction', () => {
  it('interpolates state values, prefixes, Unicode identifiers, and objects', async () => {
    await expect(
      interpolateInstruction('{name}/{app:theme}/{имя}/{details}/{missing?}', {
        name: 'Ada',
        'app:theme': 'dark',
        имя: 'Лена',
        details: {active: true},
      }),
    ).resolves.toBe('Ada/dark/Лена/{"active":true}/');
  });

  it('leaves invalid placeholders and escaped braces unchanged', async () => {
    await expect(
      interpolateInstruction('{invalid key} {{name}} {unknown:key}', {
        name: 'Ada',
      }),
    ).resolves.toBe('{invalid key} Ada {unknown:key}');
  });

  it('rejects a required missing state value', async () => {
    await expect(interpolateInstruction('{missing}', {})).rejects.toThrow(
      'Context variable not found',
    );
  });

  it('loads text and structured artifacts', async () => {
    const load = (filename: string) =>
      Promise.resolve(
        filename === 'report.md'
          ? {text: 'report'}
          : {inlineData: {data: 'eA=='}},
      );

    await expect(
      interpolateInstruction(
        '{artifact.report.md}:{artifact.data.bin}',
        {},
        load,
      ),
    ).resolves.toBe('report:{"inlineData":{"data":"eA=="}}');
  });

  it('handles optional, missing, and unavailable artifacts', async () => {
    await expect(
      interpolateInstruction('{artifact.optional.txt?}', {}, () =>
        Promise.resolve(undefined),
      ),
    ).resolves.toBe('');
    await expect(
      interpolateInstruction('{artifact.required.txt}', {}, () =>
        Promise.resolve(undefined),
      ),
    ).rejects.toThrow('not found');
    await expect(
      interpolateInstruction('{artifact.required.txt}', {}),
    ).rejects.toThrow('Artifact service is not initialized');
  });

  it('reports unserializable values', async () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    await expect(
      interpolateInstruction('{circular}', {circular}),
    ).rejects.toThrow('Failed to serialize');
  });
});

describe('resolveInstructions', () => {
  it('resolves static templates and combines global before local', async () => {
    await expect(
      resolveInstructions(
        {
          globalInstruction: ' Global {name} ',
          instruction: ' Local {count} ',
        },
        context({name: 'Ada', count: 2}),
      ),
    ).resolves.toEqual({
      globalInstruction: 'Global Ada',
      instruction: 'Local 2',
      combined: 'Global Ada\n\nLocal 2',
    });
  });

  it('runs synchronous and asynchronous providers with the same context', async () => {
    const invocation = context();
    const seen: [string, ReadonlyContext][] = [];
    const result = await resolveInstructions(
      {
        globalInstruction: (value) => {
          seen.push(['global', value]);
          return ' global ';
        },
        instruction: (value) => {
          seen.push(['local', value]);
          return Promise.resolve(' local ');
        },
      },
      invocation,
    );

    expect(seen).toEqual([
      ['global', invocation],
      ['local', invocation],
    ]);
    expect(result.combined).toBe('global\n\nlocal');
  });

  it('wraps provider and interpolation failures with their instruction kind', async () => {
    await expect(
      resolveInstructions(
        {
          instruction: () => {
            throw new Error('provider failed');
          },
        },
        context(),
      ),
    ).rejects.toThrow('evaluate instruction provider: provider failed');

    await expect(
      resolveInstructions({globalInstruction: '{missing}'}, context()),
    ).rejects.toThrow('inject session state into global instruction');
  });
});

describe('buildSessionMetadata', () => {
  it('fills missing Codex instruction fields and reasoning effort immutably', () => {
    const source = {
      keep: true,
      codex: {
        baseInstructions: 'existing',
        developerInstructions: ' ',
        config: {sandbox: 'workspace-write'},
      },
    };
    const result = buildSessionMetadata(
      source,
      {
        globalInstruction: 'new global',
        instruction: 'new local',
        combined: 'new global\n\nnew local',
      },
      ' high ',
    );

    expect(result).toEqual({
      keep: true,
      codex: {
        baseInstructions: 'existing',
        developerInstructions: 'new local',
        config: {
          sandbox: 'workspace-write',
          model_reasoning_effort: 'high',
        },
      },
    });
    expect(result).not.toBe(source);
    expect(source.codex.developerInstructions).toBe(' ');
  });

  it('returns a cloned empty-instruction metadata object', () => {
    const source = {nested: {value: 1}};
    const result = buildSessionMetadata(source, emptyInstructions);

    expect(result).toEqual(source);
    expect(result).not.toBe(source);
    expect(result.nested).not.toBe(source.nested);
  });

  it('creates metadata from absent Codex objects', () => {
    expect(
      buildSessionMetadata(undefined, {
        globalInstruction: 'global',
        instruction: '',
        combined: 'global',
      }),
    ).toEqual({codex: {baseInstructions: 'global'}});
  });

  it.each([
    [{codex: 'invalid'}, 'codex must be an object'],
    [{codex: []}, 'codex must be an object'],
    [{codex: {config: 'invalid'}}, 'codex.config must be an object'],
    [{value: 1n}, 'JSON-serializable'],
    [{value: undefined}, 'JSON-serializable'],
    [{value: Number.NaN}, 'JSON-serializable'],
  ])('rejects invalid metadata %#', (metadata, message) => {
    expect(() =>
      buildSessionMetadata(
        metadata as Record<string, unknown>,
        emptyInstructions,
        'high',
      ),
    ).toThrow(message);
  });
});

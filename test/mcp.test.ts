import {describe, expect, it} from 'vitest';

import {convertMcpServers, type McpServerConfig} from '../src/index.js';

describe('convertMcpServers', () => {
  it('returns an empty array for absent configuration', () => {
    expect(convertMcpServers(undefined)).toEqual([]);
    expect(convertMcpServers({})).toEqual([]);
  });

  it('sorts servers, command arguments, environment, and headers deterministically', () => {
    expect(
      convertMcpServers({
        zeta: {
          type: 'stdio',
          command: ['node', 'server.mjs'],
          args: ['--verbose'],
          env: {ZED: '2', ALPHA: '1'},
        },
        alpha: {
          type: 'http',
          url: ' https://example.test/mcp ',
          headers: {Zeta: '2', Authorization: 'Bearer token'},
        },
        middle: {
          type: 'sse',
          url: 'http://localhost:3000/events',
        },
      }),
    ).toEqual([
      {
        type: 'http',
        name: 'alpha',
        url: 'https://example.test/mcp',
        headers: [
          {name: 'Authorization', value: 'Bearer token'},
          {name: 'Zeta', value: '2'},
        ],
      },
      {
        type: 'sse',
        name: 'middle',
        url: 'http://localhost:3000/events',
        headers: [],
      },
      {
        name: 'zeta',
        command: 'node',
        args: ['server.mjs', '--verbose'],
        env: [
          {name: 'ALPHA', value: '1'},
          {name: 'ZED', value: '2'},
        ],
      },
    ]);
  });

  it.each([
    [{blank: {type: 'stdio', command: [' ']}} as const, 'requires a command'],
    [{' ': {type: 'stdio', command: ['node']}} as const, 'name is required'],
    [{bad: {type: 'http', url: 'not a URL'}} as const, 'invalid URL'],
    [
      {bad: {type: 'sse', url: 'ftp://example.test'}} as const,
      'must use HTTP or HTTPS',
    ],
    [{missing: undefined}, 'is undefined'],
    [{bad: {type: 'socket'}}, 'unsupported type'],
  ])('rejects invalid MCP configuration %#', (config, message) => {
    expect(() =>
      convertMcpServers(config as Readonly<Record<string, McpServerConfig>>),
    ).toThrow(message);
  });
});

import type * as acp from '@agentclientprotocol/sdk';

export interface StdioMcpServerConfig {
  readonly type: 'stdio';
  readonly command: readonly [string, ...string[]];
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}

export interface HttpMcpServerConfig {
  readonly type: 'http';
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface SseMcpServerConfig {
  readonly type: 'sse';
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
}

/**
 * Named MCP server configuration accepted by AcpAgent.
 */
export type McpServerConfig =
  StdioMcpServerConfig | HttpMcpServerConfig | SseMcpServerConfig;

/**
 * Converts named configurations to deterministic, validated ACP servers.
 */
export function convertMcpServers(
  configs: Readonly<Record<string, McpServerConfig>> | undefined,
): acp.McpServer[] {
  if (!configs) {
    return [];
  }
  return Object.keys(configs)
    .sort()
    .map((name) => convertMcpServer(name, configs[name]));
}

function convertMcpServer(
  rawName: string,
  config: McpServerConfig | undefined,
): acp.McpServer {
  const name = rawName.trim();
  if (name === '') {
    throw new Error('MCP server name is required');
  }
  if (!config) {
    throw new Error(`MCP server ${JSON.stringify(name)} is undefined`);
  }

  switch (config.type) {
    case 'stdio': {
      const [rawCommand, ...prefixArgs] = config.command;
      const command = rawCommand.trim();
      if (command === '') {
        throw new Error(
          `MCP server ${JSON.stringify(name)}: stdio requires a command`,
        );
      }
      return {
        name,
        command,
        args: [...prefixArgs, ...(config.args ?? [])],
        env: sortedEntries(config.env).map(([envName, value]) => ({
          name: envName,
          value,
        })),
      };
    }
    case 'http':
    case 'sse':
      return {
        type: config.type,
        name,
        url: validateUrl(name, config.url),
        headers: sortedEntries(config.headers).map(([headerName, value]) => ({
          name: headerName,
          value,
        })),
      };
    default:
      throw new Error(
        `MCP server ${JSON.stringify(name)}: unsupported type ${JSON.stringify(
          (config as {type: unknown}).type,
        )}`,
      );
  }
}

function validateUrl(name: string, value: string): string {
  const normalized = value.trim();
  let url: URL;
  try {
    url = new URL(normalized);
  } catch (error) {
    throw new Error(`MCP server ${JSON.stringify(name)}: invalid URL`, {
      cause: error,
    });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(
      `MCP server ${JSON.stringify(name)}: URL must use HTTP or HTTPS`,
    );
  }
  return normalized;
}

function sortedEntries(
  values: Readonly<Record<string, string>> | undefined,
): [string, string][] {
  return Object.entries(values ?? {}).sort(([left], [right]) =>
    left.localeCompare(right),
  );
}

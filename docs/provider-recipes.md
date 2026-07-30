# Provider recipes

The adapter is provider-agnostic. Authentication, model availability, and tool
behavior belong to the ACP command.

These commands were verified against upstream documentation on 2026-07-30.
Use explicit package versions in reproducible deployments.

## OpenCode

OpenCode supports ACP directly:

```ts
const agent = await createAcpAgent({
  command: ['opencode', 'acp'],
  workingDirectory: '/workspace',
  stderr: 'inherit',
});
```

The command and stdio transport are documented in
[OpenCode ACP Support](https://dev.opencode.ai/docs/acp/). Configure provider
credentials and models through OpenCode.

## Codex

```ts
const agent = await createAcpAgent({
  command: ['npx', '-y', '@agentclientprotocol/codex-acp'],
  workingDirectory: '/workspace',
  reasoningEffort: 'high',
  stderr: 'inherit',
});
```

Use the maintained
[`agentclientprotocol/codex-acp`](https://github.com/agentclientprotocol/codex-acp)
package. It supports ChatGPT login, `CODEX_API_KEY`, and `OPENAI_API_KEY`.
The older `@zed-industries/codex-acp` repository is archived, and the
`@normahq/codex-acp-bridge` command from the pinned Go baseline is retained
only as migration history.

## Claude Agent SDK

```ts
const agent = await createAcpAgent({
  command: ['npx', '-y', '@agentclientprotocol/claude-agent-acp'],
  workingDirectory: '/workspace',
  stderr: 'inherit',
});
```

The maintained
[`agentclientprotocol/claude-agent-acp`](https://github.com/agentclientprotocol/claude-agent-acp)
adapter uses the Claude Agent SDK. Configure Anthropic, Vertex AI, or Bedrock
credentials according to that adapter and the Claude SDK.

## Pi

Install and authenticate Pi first, then start its ACP bridge:

```sh
npm install -g @earendil-works/pi-coding-agent
pi
```

```ts
const agent = await createAcpAgent({
  command: ['npx', '-y', 'pi-acp'],
  workingDirectory: '/workspace',
  sessionConfig: [selectSessionConfig('thought_level', 'medium')],
  stderr: 'inherit',
});
```

See the [`pi-acp` package](https://www.npmjs.com/package/pi-acp) for current
prerequisites and limitations. The wrapper spawns the `pi` command, so it must
be available on `PATH`.

## Generic ACP

```ts
const agent = await createAcpAgent({
  command: ['/usr/local/bin/my-acp-agent', '--stdio'],
  workingDirectory: '/workspace',
  stderr: 'inherit',
});
```

The command must speak ACP JSON-RPC on stdin/stdout. Provider logging belongs
on stderr.

## MCP servers

Named MCP definitions are sorted, validated, and forwarded during
`session/new` and `session/resume`:

```ts
const agent = await createAcpAgent({
  command: ['opencode', 'acp'],
  mcpServers: {
    local_tools: {
      type: 'stdio',
      command: ['my-mcp-server'],
      args: ['--stdio'],
      env: {LOG_LEVEL: 'warn'},
    },
    remote_tools: {
      type: 'http',
      url: 'https://tools.example.com/mcp',
      headers: {Authorization: 'Bearer token'},
    },
  },
});
```

HTTP and SSE URLs must use HTTP or HTTPS. MCP credentials are forwarded to the
provider process; handle them as secrets.

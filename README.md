# adk-acpagent-js

[![npm](https://img.shields.io/npm/v/@baldaworks/adk-acpagent)](https://www.npmjs.com/package/@baldaworks/adk-acpagent)
[![CI](https://github.com/baldaworks/adk-acpagent-js/actions/workflows/ci.yml/badge.svg)](https://github.com/baldaworks/adk-acpagent-js/actions/workflows/ci.yml)
[![license](https://img.shields.io/github/license/baldaworks/adk-acpagent-js)](LICENSE)

Run Agent Client Protocol (ACP) coding agents as official Google ADK
TypeScript `BaseAgent` implementations.

`@baldaworks/adk-acpagent` starts an ACP subprocess, binds its sessions to ADK
session state, forwards structured prompts, and maps streamed messages,
thoughts, tool activity, plans, usage, permissions, and provider errors into
ADK events.

## Requirements

- Node.js 22 or newer.
- `@google/adk` 1.4.x (installed by the consuming application).
- An ACP v1-compatible provider command and its own credentials.

The adapter itself does not require Go, a Go toolchain, or Gemini credentials.

## Install

```sh
npm install @baldaworks/adk-acpagent @google/adk
```

The package is ESM-only.

## Quick start

```ts
import {InMemoryRunner} from '@google/adk';
import {createAcpAgent} from '@baldaworks/adk-acpagent';

const agent = await createAcpAgent({
  name: 'coding_agent',
  command: ['opencode', 'acp'],
  workingDirectory: '/workspace',
  instruction: 'Make focused changes and explain the result.',
  stderr: 'inherit',
});

try {
  const runner = new InMemoryRunner({agent});
  for await (const event of runner.runEphemeral({
    userId: 'example-user',
    newMessage: {parts: [{text: 'Inspect this project.'}]},
  })) {
    if (event.turnComplete) {
      console.log(
        event.content?.parts?.map((part) => part.text ?? '').join(''),
      );
    }
  }
} finally {
  await agent.close();
}
```

`createAcpAgent()` completes subprocess startup and ACP initialization before
it resolves. Always call `agent.close()` during application shutdown.

## Provider commands

| Provider         | Command                                                   |
| ---------------- | --------------------------------------------------------- |
| OpenCode         | `['opencode', 'acp']`                                     |
| Codex            | `['npx', '-y', '@agentclientprotocol/codex-acp']`         |
| Claude Agent SDK | `['npx', '-y', '@agentclientprotocol/claude-agent-acp']`  |
| Pi               | `['npx', '-y', 'pi-acp']`                                 |
| Generic ACP      | Any executable that speaks ACP JSON-RPC over stdin/stdout |

Provider packages and credentials are managed separately. Pin provider package
versions instead of relying on npm's latest release in reproducible
deployments. See [provider recipes](docs/provider-recipes.md).

Runnable TypeScript examples are in
[examples/opencode](examples/opencode/main.ts),
[examples/codex](examples/codex/main.ts),
[examples/claude](examples/claude/main.ts), and
[examples/pi](examples/pi/main.ts).

## Configuration

| Option                                       | Purpose                                                                      |
| -------------------------------------------- | ---------------------------------------------------------------------------- |
| `command`                                    | Required subprocess argv; no shell parsing is applied.                       |
| `workingDirectory`                           | Subprocess cwd and default ACP session cwd.                                  |
| `instruction` / `globalInstruction`          | Static templates or async ADK instruction providers.                         |
| `reasoningEffort`                            | Codex-compatible reasoning metadata.                                         |
| `sessionConfig`                              | Select or boolean ACP session configuration values.                          |
| `mcpServers`                                 | Named stdio, HTTP, or SSE MCP definitions forwarded to ACP.                  |
| `permissionHandler`                          | Application decision point for tool permissions.                             |
| `outputKey`                                  | ADK state key for the final visible model output.                            |
| `logger`                                     | Structured adapter diagnostics with content redaction.                       |
| `stderr`                                     | Separate provider stderr routing (`ignore`, `inherit`, `pipe`, or a stream). |
| `beforeAgentCallback` / `afterAgentCallback` | Standard ADK lifecycle callbacks.                                            |

```ts
import {
  booleanSessionConfig,
  createAcpAgent,
  selectSessionConfig,
} from '@baldaworks/adk-acpagent';

const agent = await createAcpAgent({
  command: ['npx', '-y', '@agentclientprotocol/codex-acp'],
  workingDirectory: process.cwd(),
  reasoningEffort: 'high',
  sessionConfig: [
    selectSessionConfig('mode', 'agent'),
    booleanSessionConfig('fast_mode', false),
  ],
  outputKey: 'last_agent_output',
});
```

## Permissions

Without a handler, the adapter selects an offered reject option or cancels. It
never grants permission automatically.

```ts
const agent = await createAcpAgent({
  command: ['opencode', 'acp'],
  permissionHandler: async (context, request) => {
    console.log(context.sessionId, request.toolCall, request.options);
    return {outcome: 'cancelled'};
  },
});
```

A selected option is accepted only when its ID was offered by the provider.
The public permission types do not require importing the ACP SDK.

## Documentation

- [Concepts and lifecycle](docs/concepts.md)
- [Event mapping](docs/event-mapping.md)
- [Session state](docs/session-state.md)
- [Provider recipes](docs/provider-recipes.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Go-to-TypeScript compatibility](docs/compatibility.md)
- [Generated API reference](https://baldaworks.github.io/adk-acpagent-js/)

## Development

```sh
npm ci
npm run check
```

Provider integration tests are opt-in:

```sh
ACPAGENT_OPENCODE_COMMAND_JSON='["opencode","acp"]' npm test
ACPAGENT_CODEX_COMMAND_JSON='["npx","-y","@agentclientprotocol/codex-acp"]' npm test
```

The default suite uses deterministic fake ACP subprocesses and does not require
provider credentials.

## License

MIT

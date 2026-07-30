import {InMemoryRunner, type Event} from '@google/adk';
import {describe, expect, it} from 'vitest';

import {createAcpAgent, type AcpAgent} from '../src/index.js';

const providers = [
  {
    name: 'OpenCode',
    environment: 'ACPAGENT_OPENCODE_COMMAND_JSON',
  },
  {
    name: 'Codex',
    environment: 'ACPAGENT_CODEX_COMMAND_JSON',
  },
] as const;

describe('opt-in ACP providers', () => {
  for (const provider of providers) {
    const command = parseCommand(provider.environment);
    it.runIf(command !== undefined)(
      `runs a smoke turn through ${provider.name}`,
      async () => {
        if (!command) {
          throw new Error(`${provider.environment} is not configured`);
        }
        let agent: AcpAgent | undefined;
        try {
          agent = await createAcpAgent({
            command,
            workingDirectory:
              globalThis.process.env.ACPAGENT_INTEGRATION_CWD ??
              globalThis.process.cwd(),
            stderr: 'inherit',
          });
          const events: Event[] = [];
          for await (const event of new InMemoryRunner({
            agent,
          }).runEphemeral({
            userId: `integration-${provider.name.toLowerCase()}`,
            newMessage: {
              parts: [
                {
                  text:
                    globalThis.process.env.ACPAGENT_INTEGRATION_PROMPT ??
                    'Reply with a brief acknowledgement.',
                },
              ],
            },
          })) {
            events.push(event);
          }
          const completed = events.filter((event) => event.turnComplete);
          expect(completed).toHaveLength(1);
          expect(completed[0]?.errorMessage).toBeUndefined();
        } finally {
          await agent?.close();
        }
      },
      180_000,
    );
  }
});

function parseCommand(
  environmentName: string,
): readonly [string, ...string[]] | undefined {
  const value = globalThis.process.env[environmentName]?.trim();
  if (!value) {
    return undefined;
  }
  const parsed: unknown = JSON.parse(value);
  if (
    !Array.isArray(parsed) ||
    parsed.length === 0 ||
    !parsed.every((part) => typeof part === 'string') ||
    parsed[0]?.trim() === ''
  ) {
    throw new Error(
      `${environmentName} must be a JSON array containing a command`,
    );
  }
  return parsed as [string, ...string[]];
}

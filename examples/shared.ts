import {InMemoryRunner} from '@google/adk';
import {createAcpAgent} from '@baldaworks/adk-acpagent';

export async function runProviderExample(
  command: readonly [string, ...string[]],
): Promise<void> {
  const agent = await createAcpAgent({
    command,
    workingDirectory:
      globalThis.process.env.ACP_WORKING_DIRECTORY ?? globalThis.process.cwd(),
    stderr: 'inherit',
  });
  const close = () => {
    void agent.close();
  };
  globalThis.process.once('SIGINT', close);
  globalThis.process.once('SIGTERM', close);

  try {
    const prompt =
      globalThis.process.argv.slice(2).join(' ').trim() ||
      'Briefly describe this project.';
    const runner = new InMemoryRunner({agent});
    for await (const event of runner.runEphemeral({
      userId: 'example-user',
      newMessage: {parts: [{text: prompt}]},
    })) {
      if (!event.turnComplete) {
        continue;
      }
      const output =
        event.content?.parts?.map((part) => part.text ?? '').join('') ?? '';
      if (output !== '') {
        globalThis.process.stdout.write(`${output}\n`);
      }
      if (event.errorMessage) {
        throw new Error(event.errorMessage);
      }
    }
  } finally {
    globalThis.process.removeListener('SIGINT', close);
    globalThis.process.removeListener('SIGTERM', close);
    await agent.close();
  }
}

export function reportExampleError(error: unknown): void {
  globalThis.console.error(error);
  globalThis.process.exitCode = 1;
}

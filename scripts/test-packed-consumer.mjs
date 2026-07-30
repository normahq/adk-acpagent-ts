import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const projectDirectory = resolve(
  fileURLToPath(new globalThis.URL('..', import.meta.url)),
);
const consumerDirectory = await mkdtemp(
  join(tmpdir(), 'adk-acpagent-consumer-'),
);

try {
  const pack = runCapture(
    'npm',
    ['pack', '--json', '--pack-destination', consumerDirectory],
    projectDirectory,
  );
  const packed = JSON.parse(pack);
  const entries = Array.isArray(packed)
    ? packed
    : packed !== null && typeof packed === 'object'
      ? Object.values(packed)
      : [];
  const filename = entries[0]?.filename;
  if (typeof filename !== 'string') {
    throw new Error(`npm pack returned no filename: ${pack}`);
  }

  const adkVersion = await installedVersion('@google/adk');
  const typescriptVersion = await installedVersion('typescript');
  const nodeTypesVersion = await installedVersion('@types/node');
  const tarball = join(consumerDirectory, filename);

  await writeFile(
    join(consumerDirectory, 'package.json'),
    `${JSON.stringify(
      {
        private: true,
        type: 'module',
        scripts: {build: 'tsc -p tsconfig.json'},
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    join(consumerDirectory, 'tsconfig.json'),
    `${JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          strict: true,
          skipLibCheck: true,
          outDir: 'dist',
          types: ['node'],
        },
        include: ['consumer.ts'],
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    join(consumerDirectory, 'consumer.ts'),
    `import {InMemoryRunner} from '@google/adk';
import {createAcpAgent} from '@baldaworks/adk-acpagent';

const provider = process.env.FAKE_ACP_PROVIDER;
if (!provider) throw new Error('FAKE_ACP_PROVIDER is required');

const agent = await createAcpAgent({
  command: [process.execPath, provider],
  workingDirectory: process.cwd(),
});
try {
  const runner = new InMemoryRunner({agent});
  let output = '';
  for await (const event of runner.runEphemeral({
    userId: 'packed-consumer',
    newMessage: {parts: [{text: 'consumer smoke'}]},
  })) {
    if (event.turnComplete) {
      output = event.content?.parts?.map((part) => part.text ?? '').join('') ?? '';
    }
  }
  if (output !== 'consumer smoke') {
    throw new Error(\`unexpected packed consumer output: \${JSON.stringify(output)}\`);
  }
} finally {
  await agent.close();
}
`,
  );
  const provider = join(consumerDirectory, 'fake-provider.mjs');
  await writeFile(
    provider,
    `import {createInterface} from 'node:readline';

const lines = createInterface({input: process.stdin});
const send = (message) => process.stdout.write(\`\${JSON.stringify(message)}\\n\`);
lines.on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method === 'initialize') {
    send({jsonrpc: '2.0', id: message.id, result: {
      protocolVersion: message.params.protocolVersion,
      agentCapabilities: {},
      agentInfo: {name: 'packed-consumer-provider', version: '1.0.0'},
    }});
  } else if (message.method === 'session/new') {
    send({jsonrpc: '2.0', id: message.id, result: {sessionId: 'packed-session'}});
  } else if (message.method === 'session/prompt') {
    const text = message.params.prompt
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('');
    send({jsonrpc: '2.0', method: 'session/update', params: {
      sessionId: message.params.sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: {type: 'text', text},
      },
    }});
    send({jsonrpc: '2.0', id: message.id, result: {stopReason: 'end_turn'}});
  } else if ('id' in message) {
    send({jsonrpc: '2.0', id: message.id, error: {
      code: -32601,
      message: 'Method not found',
    }});
  }
});
`,
  );

  run(
    'npm',
    [
      'install',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      tarball,
      `@google/adk@${adkVersion}`,
      `typescript@${typescriptVersion}`,
      `@types/node@${nodeTypesVersion}`,
    ],
    consumerDirectory,
  );
  run('npm', ['run', 'build'], consumerDirectory);
  run('node', ['dist/consumer.js'], consumerDirectory, {
    FAKE_ACP_PROVIDER: provider,
  });
} finally {
  await rm(consumerDirectory, {recursive: true, force: true});
}

async function installedVersion(packageName) {
  const packageJson = join(
    projectDirectory,
    'node_modules',
    ...packageName.split('/'),
    'package.json',
  );
  const parsed = JSON.parse(await readFile(packageJson, 'utf8'));
  if (typeof parsed.version !== 'string') {
    throw new Error(`installed ${packageName} has no version`);
  }
  return parsed.version;
}

function run(command, args, cwd, extraEnvironment = {}) {
  const result = spawnSync(command, args, {
    cwd,
    env: {
      ...globalThis.process.env,
      npm_config_cache: join(projectDirectory, '.npm-cache'),
      ...extraEnvironment,
    },
    stdio: 'inherit',
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} failed with status ${String(result.status)}`,
    );
  }
}

function runCapture(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    env: {
      ...globalThis.process.env,
      npm_config_cache: join(projectDirectory, '.npm-cache'),
    },
    encoding: 'utf8',
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} failed: ${result.stderr || result.stdout}`,
    );
  }
  return result.stdout;
}

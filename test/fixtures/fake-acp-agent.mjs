import {createInterface} from 'node:readline';

const process = globalThis.process;
const lines = createInterface({input: process.stdin});
const pendingPrompts = new Map();
const pendingPermissions = new Map();
const pendingInitializations = new Map();
const stalePromptSessions = new Set();
let nextPermissionId = 1;
let nextSessionId = 1;
let configOptions = process.argv.includes('config')
  ? [
      {
        type: 'select',
        id: 'model',
        name: 'Model',
        currentValue: 'small',
        options: [
          {value: 'small', name: 'Small'},
          {value: 'large', name: 'Large'},
        ],
      },
      {
        type: 'boolean',
        id: 'thinking',
        name: 'Thinking',
        currentValue: false,
      },
    ]
  : [];

if (process.argv.includes('ignore-term')) {
  process.on('SIGTERM', () => {});
  setInterval(() => {}, 1_000);
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function result(id, value) {
  send({jsonrpc: '2.0', id, result: value});
}

function update(sessionId, text) {
  send({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: {type: 'text', text},
      },
    },
  });
}

function sessionUpdate(sessionId, value) {
  send({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {sessionId, update: value},
  });
}

function promptText(params) {
  return params.prompt
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('');
}

function completePrompt(message, stopReason = 'end_turn') {
  result(message.id, {
    stopReason,
    usage: {inputTokens: 1, outputTokens: 1, totalTokens: 2},
  });
}

lines.on('line', (line) => {
  const message = JSON.parse(line);

  if (!('method' in message)) {
    const initialization = pendingInitializations.get(message.id);
    if (initialization) {
      pendingInitializations.delete(message.id);
      completeInitialization(initialization);
      return;
    }
    const prompt = pendingPermissions.get(message.id);
    if (prompt) {
      pendingPermissions.delete(message.id);
      const outcome = message.result?.outcome;
      const decision =
        outcome?.outcome === 'selected' ? outcome.optionId : 'cancelled';
      update(prompt.params.sessionId, `permission:${decision}`);
      completePrompt(prompt);
    }
    return;
  }

  switch (message.method) {
    case 'initialize':
      if (process.argv.includes('permission-before-init')) {
        const permissionId = `permission-${nextPermissionId++}`;
        pendingInitializations.set(permissionId, message);
        send({
          jsonrpc: '2.0',
          id: permissionId,
          method: 'session/request_permission',
          params: {
            sessionId: 'initializing',
            toolCall: {toolCallId: 'init-tool', title: 'Initialization'},
            options: [
              {
                optionId: 'reject_once',
                name: 'Reject',
                kind: 'reject_once',
              },
            ],
          },
        });
      } else {
        completeInitialization(message);
      }
      break;
    case 'session/new':
      result(message.id, {
        sessionId: `fake-session-${nextSessionId++}`,
        configOptions,
      });
      break;
    case 'session/resume':
      result(message.id, {
        configOptions: [],
      });
      break;
    case 'session/set_config_option':
      configOptions = configOptions.map((option) =>
        option.id === message.params.configId
          ? {...option, currentValue: message.params.value}
          : option,
      );
      result(message.id, {configOptions});
      break;
    case 'session/set_mode':
      result(message.id, {});
      break;
    case 'session/prompt': {
      const text = promptText(message.params);
      if (
        (text === 'stale' || text === 'stale-provider-error') &&
        !stalePromptSessions.has(message.params.sessionId)
      ) {
        stalePromptSessions.add(message.params.sessionId);
        send({
          jsonrpc: '2.0',
          id: message.id,
          error: {code: -32000, message: 'session not found'},
        });
        break;
      }
      if (text === 'provider-error' || text === 'stale-provider-error') {
        send({
          jsonrpc: '2.0',
          id: message.id,
          error: {
            code: -32000,
            message: 'provider request failed',
            data: {
              provider_error: {
                kind: 'quota_exceeded',
                message: 'test quota exhausted',
                retryable: false,
              },
            },
          },
        });
        break;
      }
      if (text === 'plan') {
        sessionUpdate(message.params.sessionId, {
          sessionUpdate: 'plan',
          entries: [
            {
              content: 'Complete work',
              status: 'completed',
              priority: 'high',
            },
          ],
        });
        update(message.params.sessionId, 'plan complete');
        completePrompt(message);
        break;
      }
      if (text === 'ignored-update') {
        sessionUpdate(message.params.sessionId, {
          sessionUpdate: 'future_update',
          secret: 'not logged',
        });
        update(message.params.sessionId, 'visible');
        completePrompt(message);
        break;
      }
      if (text === 'malformed-update') {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {sessionId: message.params.sessionId, update: null},
        });
        update(message.params.sessionId, 'survived');
        completePrompt(message);
        break;
      }
      if (text === 'terminal-meta-error') {
        result(message.id, {
          stopReason: 'end_turn',
          _meta: {
            error: {
              message: 'terminal provider failure',
              code: 'provider_failed',
            },
          },
        });
        break;
      }
      if (text === 'exit') {
        process.exit(17);
      }
      if (text === 'wait') {
        pendingPrompts.set(message.params.sessionId, message);
        break;
      }
      if (text === 'update-wait') {
        update(message.params.sessionId, 'ready');
        pendingPrompts.set(message.params.sessionId, message);
        break;
      }
      if (text === 'slow-updates') {
        update(message.params.sessionId, 'first');
        completePrompt(message);
        setTimeout(() => {
          update(message.params.sessionId, 'second');
        }, 5);
        break;
      }
      if (text === 'multiple-updates') {
        update(message.params.sessionId, 'first');
        update(message.params.sessionId, 'second');
        completePrompt(message);
        break;
      }
      if (text === 'permission' || text === 'permission-no-reject') {
        const permissionId = `permission-${nextPermissionId++}`;
        pendingPermissions.set(permissionId, message);
        const rejectOption =
          text === 'permission'
            ? [
                {
                  optionId: 'reject_once',
                  name: 'Reject',
                  kind: 'reject_once',
                },
              ]
            : [];
        send({
          jsonrpc: '2.0',
          id: permissionId,
          method: 'session/request_permission',
          params: {
            sessionId: message.params.sessionId,
            toolCall: {toolCallId: 'tool-1', title: 'Test tool'},
            options: [
              {
                optionId: 'allow_once',
                name: 'Allow',
                kind: 'allow_once',
              },
              ...rejectOption,
            ],
          },
        });
        break;
      }
      update(message.params.sessionId, text);
      completePrompt(message);
      break;
    }
    case 'session/cancel': {
      const prompt = pendingPrompts.get(message.params.sessionId);
      if (prompt) {
        pendingPrompts.delete(message.params.sessionId);
        completePrompt(prompt, 'cancelled');
      }
      break;
    }
    case '$/cancel_request':
      break;
    case 'test/echo':
      result(message.id, message.params);
      break;
    case 'test/inactive-update':
      result(message.id, {});
      setTimeout(() => {
        update(message.params.sessionId, 'inactive');
      }, 0);
      break;
    case 'test/notification':
      update(message.params.sessionId, 'notified');
      break;
    default:
      if ('id' in message) {
        send({
          jsonrpc: '2.0',
          id: message.id,
          error: {code: -32601, message: 'Method not found'},
        });
      }
  }
});

function completeInitialization(message) {
  result(message.id, {
    protocolVersion: process.argv.includes('bad-version')
      ? 0
      : message.params.protocolVersion,
    agentCapabilities: {
      promptCapabilities: {image: true, audio: true, embeddedContext: true},
      sessionCapabilities: {resume: {}},
    },
    agentInfo: {name: 'fake-acp-agent', version: '1.0.0'},
  });
}

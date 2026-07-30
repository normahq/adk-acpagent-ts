# Session state

The adapter never mutates `InvocationContext.session.state` directly. Durable
changes are emitted through `Event.actions.stateDelta` for the ADK runner to
persist.

## Keys

| Export                  | Wire key      | Purpose                                        |
| ----------------------- | ------------- | ---------------------------------------------- |
| `ACP_CWD_STATE_KEY`     | `cwd`         | Per-ADK-session ACP working directory override |
| `ACP_SESSION_STATE_KEY` | `acp_session` | Remote session binding, metadata, and config   |
| `ACP_PLAN_STATE_KEY`    | `acp_plan`    | Latest provider plan                           |

An ACP binding has this shape:

```ts
{
  acp_session: {
    session_id: 'provider-session-id',
    config_values: [
      {id: 'model', value: 'provider/model'},
      {id: 'fast_mode', type: 'boolean', value: true},
    ],
    meta: {
      codex: {approvalMode: 'manual'},
    },
  },
}
```

`acp_session` is adapter-owned, but applications may seed `meta` and
`config_values` before the first invocation.

## Working directory

`workingDirectory` is both the subprocess cwd and the default ACP session cwd.
An ADK state `cwd` string overrides the session cwd. The resolved path must
exist and be a directory.

```ts
for await (const event of runner.runAsync({
  userId: 'user',
  sessionId: 'session',
  newMessage: {parts: [{text: 'Inspect service A'}]},
  stateDelta: {cwd: '/workspace/service-a'},
})) {
  // ...
}
```

## Metadata and instructions

`acp_session.meta` is cloned and forwarded as `_meta` on `session/new` and
`session/resume`. It must be finite, circular-free JSON data.

For new sessions, resolved instructions fill
`codex.baseInstructions` and `codex.developerInstructions` only when the
caller did not already supply those fields. `reasoningEffort` writes
`codex.config.model_reasoning_effort`.

## Session configuration

Default values are configured on the agent:

```ts
import {
  booleanSessionConfig,
  createAcpAgent,
  selectSessionConfig,
} from '@baldaworks/adk-acpagent';

const agent = await createAcpAgent({
  command: ['opencode', 'acp'],
  sessionConfig: [
    selectSessionConfig('model', 'provider/model'),
    selectSessionConfig('mode', 'agent'),
    booleanSessionConfig('fast_mode', true),
  ],
});
```

Per-session values in `acp_session.config_values` override defaults by ID.
Known options use `session/set_config_option`. A `mode` select value falls back
to legacy `session/set_mode` when the agent advertises modes but no matching
config option.

The adapter persists values returned by session creation, resume, configuration
responses, and update notifications.

## Output state

When `outputKey` is non-empty, the final visible model text is repeated at that
state key on the turn-complete event:

```ts
const agent = await createAcpAgent({
  command: ['opencode', 'acp'],
  outputKey: 'last_agent_output',
});
```

Partial streaming events never write `outputKey`.

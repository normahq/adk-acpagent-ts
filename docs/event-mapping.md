# Event mapping

ACP `session/update` notifications become ADK `Event` objects. Streaming
message, thought, state, and usage updates are partial. A successful prompt
ends with one `turnComplete` event.

## Messages and content

| ACP update            | ADK event                                                |
| --------------------- | -------------------------------------------------------- |
| `user_message_chunk`  | user content, one mapped part, `partial: true`           |
| `agent_message_chunk` | model content, one mapped part, `partial: true`          |
| `agent_thought_chunk` | model content with `part.thought: true`, `partial: true` |

Text, image data/URI, audio data, resource links, and embedded text/blob
resources are supported. Default MIME types are `image/jpeg`, `audio/wav`, and
`application/octet-stream`.

ACP message IDs are stored at
`event.customMetadata.acp_message_id`. A typed `messageId` takes precedence
over the legacy `_meta.messageId`.

Malformed content and unknown update discriminators are diagnosed and ignored.
Diagnostics contain the discriminator and reason, never the payload.

## Tool activity

`tool_call` maps to a model function call:

- `functionCall.id`: ACP tool call ID
- `functionCall.name`: `acp_tool_call`
- `functionCall.args`: name, kind, status, title, content, locations, raw input,
  and raw output when present

`tool_call_update` maps to a function response named
`acp_tool_call_update`. Pending and in-progress IDs are also listed in
`event.longRunningToolIds`.

## State updates

`plan` and current ACP `plan_update` / `plan_removed` variants emit
`actions.stateDelta.acp_plan`. A legacy structured plan stores:

```json
{
  "entries": [
    {"content": "Implement", "status": "in_progress", "priority": "high"}
  ]
}
```

The final event repeats the latest plan snapshot.

`current_mode_update` and `config_option_update` write the current selection to
`actions.stateDelta.acp_session.config_values`.

`available_commands_update` and `session_info_update` are non-user-visible and
do not produce events.

## Usage and completion

Prompt result usage maps as follows:

| ACP usage          | ADK usage metadata        |
| ------------------ | ------------------------- |
| `inputTokens`      | `promptTokenCount`        |
| `outputTokens`     | `candidatesTokenCount`    |
| `totalTokens`      | `totalTokenCount`         |
| `cachedReadTokens` | `cachedContentTokenCount` |
| `thoughtTokens`    | `thoughtsTokenCount`      |

Legacy token-bearing `usage_update` notifications use the same fields.
Stable ACP context usage projects `size` to `promptTokenCount` and `used` to
`totalTokenCount`.

Stop reasons map to ADK finish reasons:

| ACP                              | ADK                         |
| -------------------------------- | --------------------------- |
| `end_turn`                       | `STOP`                      |
| `max_tokens`                     | `MAX_TOKENS`                |
| `refusal`                        | `PROHIBITED_CONTENT`        |
| `cancelled`, `max_turn_requests` | `OTHER`                     |
| unknown                          | `FINISH_REASON_UNSPECIFIED` |

The final event has `turnComplete: true`, accumulated visible model text,
usage, finish reason, the ACP session binding, latest plan, and configured
output state.

## Provider errors

ACP `_meta.provider_error` is normalized into:

- `event.errorCode`: `acp_provider_error:<kind>`
- `event.errorMessage`: human-readable `AcpProviderError.message`
- `event.customMetadata.acp_provider_error`: JSON-serializable fields

Use `providerErrorFromAdkMetadata()` to recover the structured error. JSON-RPC
request failures with the same wire data are thrown as `AcpProviderError`.
Terminal `_meta.error` values become ADK error code/message when no visible
reply exists.

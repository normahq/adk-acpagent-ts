# Concepts

`@baldaworks/adk-acpagent` connects two layers:

- Google ADK owns runners, callbacks, invocation context, event persistence,
  session state, artifacts, and composition.
- An ACP coding agent owns provider interaction, coding tools, and its remote
  conversation session.

`AcpAgent` is an official ADK `BaseAgent`. One instance owns one persistent ACP
subprocess. Multiple ADK sessions can share that subprocess while their active
prompts and ACP session IDs remain isolated.

## Lifecycle

`createAcpAgent()`:

1. validates MCP configuration;
2. starts the configured command without shell parsing;
3. establishes newline-delimited JSON-RPC over stdin/stdout;
4. sends ACP `initialize`; and
5. returns only after the protocol version is accepted.

The first invocation in an ADK session creates an ACP session with
`session/new`. Its ID is emitted through an ADK state delta under
`acp_session.session_id`. Later invocations reuse that ID.

If a prompt reports a stale or missing session and the provider advertised
resume support, the adapter tries `session/resume`. A missing remote session
falls back to `session/new`. `session/load` is intentionally not used because
it replays history that the adapter does not project into ADK event history.

Call `agent.close()` at shutdown. Close is idempotent, cancels active work,
closes the protocol connection, sends `SIGTERM`, and escalates to `SIGKILL` if
the child does not exit.

## ADK callbacks and cancellation

`BaseAgent` owns `beforeAgentCallback` and `afterAgentCallback`; the adapter
does not duplicate callback execution. `InvocationContext.abortSignal` is
forwarded to session requests and prompt execution. Aborting a prompt sends
ACP `session/cancel`.

ADK live audio/video runs are not supported. `runLive()` fails explicitly.

## Structured prompts

Ordered ADK parts are converted without flattening:

| ADK part           | ACP block                                        |
| ------------------ | ------------------------------------------------ |
| text               | text                                             |
| inline image       | image data                                       |
| inline audio       | audio data                                       |
| other inline bytes | embedded blob resource with a stable SHA-256 URI |
| image file data    | image URI                                        |
| other file data    | resource link                                    |

Unsupported function calls, tool responses, executable code, and malformed
media fail before a prompt is sent. Empty text parts are skipped; a prompt with
no usable blocks is rejected.

Global and local instructions are resolved sequentially. Static templates use
ADK state and artifact placeholders; async providers receive a
`ReadonlyContext`. Instructions are added to new-session Codex metadata and
prepended as a separate first-prompt text block, preserving media order.

## Permissions

ACP permission requests are translated into transport-neutral
`PermissionRequest` values. The handler receives the `ReadonlyContext`
associated with the active session prompt, including during concurrent prompts
for different sessions.

The selected ID is validated against the offered choices. Without a handler,
the adapter chooses an offered reject option or cancels. It never grants by
default.

## Diagnostics and stderr

`logger` receives dependency-free structured records. Diagnostics retain
protocol shape, counts, session IDs, and process status, but omit prompt text,
encoded media, resource URIs, and raw payloads.

Provider stderr is a separate channel configured with `stderr`. It can contain
provider-controlled sensitive data; route it deliberately.

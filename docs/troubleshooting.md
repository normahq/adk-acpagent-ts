# Troubleshooting

## The subprocess does not start

`command` is an argv tuple, not a shell string. Confirm the binary is on
`PATH`, every argument is separate, and `workingDirectory` exists.

```ts
stderr: 'inherit';
```

is useful during local diagnosis. A spawn or unexpected exit becomes
`AcpProcessError` with exit code and signal fields.

## The JSON-RPC stream is corrupted

ACP protocol data must be the only content on stdout. Provider logs, progress
messages, and debug output belong on stderr. Select the provider's ACP/stdio
mode and route `stderr` separately.

## A session fails after process or provider restart

The ADK session may hold an ACP ID that is no longer active. The adapter
recognizes not-found/invalid-session request failures, tries `session/resume`
when supported, and otherwise creates a replacement session.

If recovery fails, inspect provider stderr and confirm the installed adapter
implements stable ACP v1 resume.

## Session configuration is ignored

- Use the exact config ID and value advertised by `session/new` or
  `session/resume`.
- Use `selectSessionConfig()` for select values and
  `booleanSessionConfig()` for boolean values.
- A provider that returns neither a matching config option nor legacy modes
  cannot apply the requested value.
- Enable structural diagnostics and provider stderr while inspecting
  negotiation.

## Permissions are always denied

No handler means reject-or-cancel by design. Provide `permissionHandler`, show
the offered options to an authorized user or policy engine, and return one
offered ID:

```ts
permissionHandler: async (_context, request) => {
  const reject = request.options.find((option) =>
    option.kind.startsWith('reject_'),
  );
  return reject
    ? {outcome: 'selected', optionId: reject.id}
    : {outcome: 'cancelled'};
},
```

Unknown or empty IDs are converted to cancellation.

## Provider errors

Message metadata and prompt terminal metadata become ADK error fields.
JSON-RPC failures with structured `provider_error` data are thrown as
`AcpProviderError`.

```ts
import {
  AcpProviderError,
  providerErrorFromAdkMetadata,
} from '@baldaworks/adk-acpagent';

const structured = providerErrorFromAdkMetadata(event.customMetadata);
if (structured?.retryable) {
  // apply application retry policy
}

try {
  // run the agent
} catch (error) {
  if (error instanceof AcpProviderError) {
    console.error(error.kind, error.requestId, error.providerMessage);
  }
}
```

Kinds commonly include `quota_exceeded`, `authentication_required`,
`payment_required`, `rate_limited`, `unavailable`, `invalid_request`, and
`unknown`. Custom non-empty kinds are preserved.

## A prompt is already active

One ACP session cannot process two prompt turns concurrently.
`PromptAlreadyActiveError` identifies that session. Different ACP sessions may
run concurrently through the same agent process.

Serialize calls for the same ADK session, or use different sessions.

## Shutdown hangs

`close()` first requests graceful termination and then force-kills after a
short timeout. Ensure application signal handlers await close and do not keep
creating new runs during shutdown.

## Diagnostics and sensitive data

Adapter diagnostics omit prompt and raw update content. Provider stderr is not
redacted and may include provider-owned request details. Capture it only in a
controlled destination.

# Go-to-TypeScript compatibility

This implementation is behaviorally based on
`normahq/go-adk-acpagent` commit
`53bc2b60f5cd58250d1bf40d1ec326a039a966d5`. It is an idiomatic TypeScript
port, not a source-level translation.

## Public API mapping

| Go v2                               | TypeScript                       |
| ----------------------------------- | -------------------------------- |
| `NewWithContext(ctx, Config)`       | `await createAcpAgent(config)`   |
| `*Agent` implementing `agent.Agent` | `AcpAgent extends BaseAgent`     |
| `Agent.Close()`                     | `await agent.close()`            |
| `Config.Command`                    | `command` readonly argv tuple    |
| `Config.WorkingDir`                 | `workingDirectory`               |
| `Config.Instruction`                | `instruction`                    |
| `Config.GlobalInstruction`          | `globalInstruction`              |
| `InstructionProvider`               | `AcpInstruction` async provider  |
| `Config.SessionConfig`              | `sessionConfig`                  |
| `SelectSessionConfigValue`          | `selectSessionConfig()`          |
| `BooleanSessionConfigValue`         | `booleanSessionConfig()`         |
| `Config.MCPServers`                 | `mcpServers`                     |
| `Config.PermissionHandler`          | `permissionHandler`              |
| `Config.OutputKey`                  | `outputKey`                      |
| `Config.Logger`                     | `logger: DiagnosticLogger`       |
| `Config.Stderr io.Writer`           | `stderr: AcpStderr`              |
| `acperror.ProviderError`            | `AcpProviderError`               |
| `acperror.FromADKMetadata`          | `providerErrorFromAdkMetadata()` |

State keys keep the same wire values:

- `SessionStateKey` -> `ACP_SESSION_STATE_KEY` (`acp_session`)
- `PlanStateKey` -> `ACP_PLAN_STATE_KEY` (`acp_plan`)
- `CWDStateKey` -> `ACP_CWD_STATE_KEY` (`cwd`)

## Deliberate TypeScript differences

- Construction is asynchronous because subprocess startup and ACP initialize
  are promise-based.
- Cancellation uses the ADK `InvocationContext.abortSignal`.
- Runs are ADK async generators rather than Go iterators.
- `BaseAgent` owns before/after callback execution.
- Session state changes are emitted as event deltas and never mutated directly.
- The runtime is Node.js ESM only; browser subprocess execution is unsupported.
- Permission decisions are a discriminated union rather than `Canceled` plus an
  optional ID.
- The TypeScript mapper supports current ACP `plan_update` and `plan_removed`
  variants in addition to the pinned baseline's `plan`.

## Provider command changes

The pinned Go baseline documented
`@normahq/codex-acp-bridge@latest`, which remains the Codex command in this
TypeScript implementation. Claude examples use the maintained
`@agentclientprotocol/claude-agent-acp` package rather than the older Zed
package.

## Behavior retained

- one subprocess per agent and multiple session-scoped active prompts;
- create/reuse/resume session binding;
- ordered structured content and first-turn instructions;
- session config and legacy mode fallback;
- MCP forwarding;
- safe permission defaults;
- partial message/thought/tool/plan/usage events;
- final output, plan, binding, usage, finish reason, and provider errors;
- redacted structural diagnostics and independently routed provider stderr.

/**
 * ACP-backed custom agent support for Google ADK TypeScript.
 *
 * @packageDocumentation
 */
export {AcpAgent, createAcpAgent, type AcpAgentConfig} from './agent.js';
export {
  AcpClient,
  AcpProcessError,
  PromptAlreadyActiveError,
  type AcpClientOptions,
  type AcpPromptMessage,
  type AcpStderr,
  type ProtocolPermissionHandler,
} from './client.js';
export {
  convertPromptContent,
  prependInstructions,
  type AdkContent,
  type AdkPart,
} from './content.js';
export {
  buildSessionMetadata,
  interpolateInstruction,
  resolveInstructions,
  type AcpInstruction,
  type InstructionConfig,
  type ResolvedInstructions,
} from './instructions.js';
export {
  ACP_MESSAGE_ID_METADATA_KEY,
  ACP_TOOL_CALL_NAME,
  ACP_TOOL_CALL_UPDATE_NAME,
  createAcpCompletionEvent,
  mapAcpSessionUpdate,
  mapAcpStopReason,
  mapAcpUsage,
  terminalErrorFromPromptMetadata,
  type AcpFinishReason,
  type AcpTerminalError,
  type CreateAcpCompletionEventOptions,
  type MapAcpSessionUpdateOptions,
} from './events.js';
export {
  ACP_PROVIDER_ERROR_METADATA_KEY,
  ACP_PROVIDER_ERROR_WIRE_KEY,
  AcpProviderError,
  providerErrorFromAdkMetadata,
  providerErrorFromMetadata,
  providerErrorFromWireData,
  type AcpProviderErrorInit,
  type AcpProviderErrorKind,
} from './errors/provider-error.js';
export {
  type DiagnosticLevel,
  type DiagnosticLogger,
  type DiagnosticRecord,
} from './logging.js';
export {
  type PermissionContent,
  type PermissionDecision,
  type PermissionHandler,
  type PermissionLocation,
  type PermissionOption,
  type PermissionOptionKind,
  type PermissionRequest,
  type PermissionToolCall,
} from './permission.js';
export {
  convertMcpServers,
  type HttpMcpServerConfig,
  type McpServerConfig,
  type SseMcpServerConfig,
  type StdioMcpServerConfig,
} from './mcp.js';
export {
  ACP_CWD_STATE_KEY,
  ACP_PLAN_STATE_KEY,
  ACP_SESSION_STATE_KEY,
  AcpSessionManager,
  booleanSessionConfig,
  buildFinalStateDelta,
  buildSessionState,
  isAcpSessionNotFoundError,
  resolveSessionConfig,
  selectSessionConfig,
  type AcpSessionManagerOptions,
  type FinalStateDeltaOptions,
  type RemoteSession,
  type ResolvedSessionConfig,
  type SessionConfigValue,
  type SessionRpcClient,
} from './session.js';

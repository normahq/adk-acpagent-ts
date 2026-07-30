/**
 * Severity used by adapter diagnostic records.
 */
export type DiagnosticLevel = 'debug' | 'info' | 'warn' | 'error';

/**
 * One structured adapter diagnostic.
 *
 * Diagnostic data is intentionally limited to protocol shape and process
 * metadata. Prompt content and raw ACP payloads must not be included.
 */
export interface DiagnosticRecord {
  readonly level: DiagnosticLevel;
  readonly component: string;
  readonly message: string;
  readonly data?: Readonly<Record<string, unknown>>;
}

/**
 * Dependency-free sink for structured adapter diagnostics.
 */
export type DiagnosticLogger = (record: DiagnosticRecord) => void;

export function emitDiagnostic(
  logger: DiagnosticLogger | undefined,
  record: DiagnosticRecord,
): void {
  logger?.(record);
}

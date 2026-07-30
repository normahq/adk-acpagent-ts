import type {InstructionProvider, ReadonlyContext} from '@google/adk';

/**
 * Static or invocation-dependent instruction.
 */
export type AcpInstruction = string | InstructionProvider;

/**
 * Resolved global and local instructions for one invocation.
 */
export interface ResolvedInstructions {
  readonly globalInstruction: string;
  readonly instruction: string;
  readonly combined: string;
}

export interface InstructionConfig {
  readonly globalInstruction?: AcpInstruction;
  readonly instruction?: AcpInstruction;
}

/**
 * Resolves providers or interpolates static templates using ADK state.
 */
export async function resolveInstructions(
  config: InstructionConfig,
  context: ReadonlyContext,
): Promise<ResolvedInstructions> {
  const globalInstruction = await resolveInstruction(
    config.globalInstruction,
    context,
    'global instruction',
  );
  const instruction = await resolveInstruction(
    config.instruction,
    context,
    'instruction',
  );
  return {
    globalInstruction,
    instruction,
    combined: [globalInstruction, instruction].filter(Boolean).join('\n\n'),
  };
}

/**
 * Implements the documented ADK state and artifact placeholder behavior.
 */
export async function interpolateInstruction(
  template: string,
  state: Readonly<Record<string, unknown>>,
  loadArtifact?: (filename: string) => Promise<unknown>,
): Promise<string> {
  const matches = [...template.matchAll(/\{+[^{}]*}+/g)];
  let cursor = 0;
  const output: string[] = [];
  for (const match of matches) {
    const raw = match[0];
    const index = match.index;
    output.push(template.slice(cursor, index));
    output.push(await resolvePlaceholder(raw, state, loadArtifact));
    cursor = index + raw.length;
  }
  output.push(template.slice(cursor));
  return output.join('');
}

/**
 * Adds Codex instruction and reasoning metadata without mutating caller input.
 */
export function buildSessionMetadata(
  metadata: Readonly<Record<string, unknown>> | undefined,
  instructions: ResolvedInstructions,
  reasoningEffort?: string,
): Record<string, unknown> {
  const result = cloneMetadata(metadata);
  const effort = reasoningEffort?.trim() ?? '';
  if (instructions.combined === '' && effort === '') {
    return result;
  }

  const codex = objectProperty(result, 'codex');
  setIfEmpty(codex, 'baseInstructions', instructions.globalInstruction);
  setIfEmpty(codex, 'developerInstructions', instructions.instruction);
  if (effort !== '') {
    const config = objectProperty(codex, 'config', 'codex.config');
    config.model_reasoning_effort = effort;
    codex.config = config;
  }
  if (Object.keys(codex).length > 0) {
    result.codex = codex;
  }
  assertJsonSerializable(result);
  return result;
}

async function resolveInstruction(
  value: AcpInstruction | undefined,
  context: ReadonlyContext,
  label: string,
): Promise<string> {
  if (typeof value === 'function') {
    try {
      return (await value(context)).trim();
    } catch (error) {
      throw new Error(`evaluate ${label} provider: ${errorMessage(error)}`, {
        cause: error,
      });
    }
  }
  const template = value?.trim() ?? '';
  if (template === '') {
    return '';
  }
  try {
    const artifactService = context.invocationContext.artifactService;
    return (
      await interpolateInstruction(
        template,
        context.state.toRecord(),
        artifactService
          ? async (filename) => artifactService.loadArtifact({filename})
          : undefined,
      )
    ).trim();
  } catch (error) {
    throw new Error(
      `inject session state into ${label}: ${errorMessage(error)}`,
      {
        cause: error,
      },
    );
  }
}

async function resolvePlaceholder(
  raw: string,
  state: Readonly<Record<string, unknown>>,
  loadArtifact: ((filename: string) => Promise<unknown>) | undefined,
): Promise<string> {
  let key = raw.replace(/^\{+/, '').replace(/\}+$/, '').trim();
  const optional = key.endsWith('?');
  if (optional) {
    key = key.slice(0, -1);
  }

  if (key.startsWith('artifact.')) {
    if (!loadArtifact) {
      throw new Error('Artifact service is not initialized.');
    }
    const filename = key.slice('artifact.'.length);
    const artifact = await loadArtifact(filename);
    if (artifact === undefined) {
      if (optional) {
        return '';
      }
      throw new Error(`Artifact ${filename} not found.`);
    }
    return formatValue(artifact, true);
  }
  if (!isValidStateName(key)) {
    return raw;
  }
  if (Object.hasOwn(state, key)) {
    return formatValue(state[key]);
  }
  if (optional) {
    return '';
  }
  throw new Error(`Context variable not found: \`${key}\`.`);
}

function formatValue(value: unknown, artifact = false): string {
  if (typeof value === 'string') {
    return value;
  }
  if (
    artifact &&
    typeof value === 'object' &&
    value !== null &&
    'text' in value &&
    typeof value.text === 'string'
  ) {
    return value.text;
  }
  if (typeof value === 'object' && value !== null) {
    try {
      return JSON.stringify(value);
    } catch (error) {
      throw new Error(
        `Failed to serialize value for instruction template: ${errorMessage(error)}`,
        {cause: error},
      );
    }
  }
  return String(value);
}

function isValidStateName(value: string): boolean {
  const parts = value.split(':');
  if (parts.length === 1) {
    return isIdentifier(value);
  }
  return (
    parts.length === 2 &&
    ['app', 'user', 'temp'].includes(parts[0] ?? '') &&
    isIdentifier(parts[1] ?? '')
  );
}

function isIdentifier(value: string): boolean {
  return /^[\p{L}_][\p{L}\p{N}_]*$/u.test(value);
}

function cloneMetadata(
  metadata: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> {
  if (!metadata) {
    return {};
  }
  return JSON.parse(serializeJson(metadata)) as Record<string, unknown>;
}

function objectProperty(
  parent: Readonly<Record<string, unknown>>,
  key: string,
  path = key,
): Record<string, unknown> {
  const value = parent[key];
  if (value === undefined || value === null) {
    return {};
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`ACP session metadata ${path} must be an object`);
  }
  return structuredClone(value as Record<string, unknown>);
}

function setIfEmpty(
  metadata: Record<string, unknown>,
  key: string,
  value: string,
): void {
  const normalized = value.trim();
  if (normalized === '') {
    return;
  }
  const existing = metadata[key];
  if (
    existing !== undefined &&
    existing !== null &&
    (typeof existing !== 'string' || existing.trim() !== '')
  ) {
    return;
  }
  metadata[key] = normalized;
}

function assertJsonSerializable(value: unknown): void {
  serializeJson(value);
}

function serializeJson(value: unknown): string {
  try {
    const serialized = JSON.stringify(value, (_key, nested: unknown) => {
      if (
        nested === undefined ||
        typeof nested === 'function' ||
        typeof nested === 'symbol' ||
        typeof nested === 'bigint' ||
        (typeof nested === 'number' && !Number.isFinite(nested))
      ) {
        throw new TypeError(`unsupported JSON value ${String(nested)}`);
      }
      return nested;
    });
    return serialized;
  } catch (error) {
    throw new Error(`ACP session metadata must be JSON-serializable`, {
      cause: error,
    });
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

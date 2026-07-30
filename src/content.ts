import {createHash} from 'node:crypto';
import {posix} from 'node:path';

import type * as acp from '@agentclientprotocol/sdk';

/**
 * Structural subset of a Google Gen AI content value accepted by the adapter.
 */
export interface AdkContent {
  readonly parts?: readonly AdkPart[];
  readonly role?: string;
}

/**
 * Structural subset of a Google Gen AI part, including unsupported fields so
 * invalid mixed-content inputs can be rejected explicitly.
 */
export interface AdkPart {
  readonly text?: string;
  readonly inlineData?: {
    readonly data?: string;
    readonly displayName?: string;
    readonly mimeType?: string;
  };
  readonly fileData?: {
    readonly displayName?: string;
    readonly fileUri?: string;
    readonly mimeType?: string;
  };
  readonly functionCall?: unknown;
  readonly functionResponse?: unknown;
  readonly executableCode?: unknown;
  readonly codeExecutionResult?: unknown;
  readonly toolCall?: unknown;
  readonly toolResponse?: unknown;
}

const CONTENT_FIELDS = [
  'text',
  'inlineData',
  'fileData',
  'functionCall',
  'functionResponse',
  'executableCode',
  'codeExecutionResult',
  'toolCall',
  'toolResponse',
] as const;

/**
 * Converts ordered ADK prompt parts to stable ACP v1 content blocks.
 */
export function convertPromptContent(
  content: AdkContent | undefined,
): acp.ContentBlock[] {
  if (!content?.parts) {
    throw new Error('prompt content is empty');
  }

  const blocks: acp.ContentBlock[] = [];
  for (const [index, part] of content.parts.entries()) {
    try {
      const block = convertPromptPart(part);
      if (block) {
        blocks.push(block);
      }
    } catch (error) {
      throw new Error(
        `convert prompt part ${String(index)}: ${errorMessage(error)}`,
        {cause: error},
      );
    }
  }
  if (blocks.length === 0) {
    throw new Error('prompt content is empty');
  }
  return blocks;
}

/**
 * Prepends first-turn instructions without flattening or reordering media.
 */
export function prependInstructions(
  instructions: string,
  prompt: readonly acp.ContentBlock[],
): acp.ContentBlock[] {
  const normalized = instructions.trim();
  if (normalized === '') {
    return [...prompt];
  }
  return [{type: 'text', text: `${normalized}\n\nUser message:\n`}, ...prompt];
}

function convertPromptPart(part: AdkPart): acp.ContentBlock | undefined {
  const fields = CONTENT_FIELDS.filter(
    (field) => part[field] !== undefined && part[field] !== null,
  );
  if (fields.length > 1) {
    throw new Error(`part has multiple content fields: ${fields.join(', ')}`);
  }
  const [field] = fields;
  if (!field) {
    throw new Error('part has no supported content field');
  }

  if (field === 'text' && typeof part.text === 'string') {
    return convertText(part.text);
  }
  if (field === 'inlineData' && part.inlineData) {
    return convertInlineData(part.inlineData);
  }
  if (field === 'fileData' && part.fileData) {
    return convertFileData(part.fileData);
  }
  throw new Error(`unsupported ADK content field ${field}`);
}

function convertText(text: string): acp.ContentBlock | undefined {
  if (text.trim() === '') {
    return undefined;
  }
  return {type: 'text', text};
}

function convertInlineData(
  inlineData: NonNullable<AdkPart['inlineData']>,
): acp.ContentBlock {
  const data = inlineData.data?.trim();
  if (!data) {
    throw new Error('inline data is empty');
  }
  const bytes = decodeBase64(data);
  const mimeType = inlineData.mimeType?.trim().toLowerCase() ?? '';

  if (mimeType.startsWith('image/')) {
    return {type: 'image', data, mimeType};
  }
  if (mimeType.startsWith('audio/')) {
    return {type: 'audio', data, mimeType};
  }

  const resource: acp.BlobResourceContents = {
    blob: data,
    uri: `urn:adk:inline:${createHash('sha256').update(bytes).digest('hex')}`,
    ...(mimeType === '' ? {} : {mimeType}),
  };
  return {type: 'resource', resource};
}

function convertFileData(
  fileData: NonNullable<AdkPart['fileData']>,
): acp.ContentBlock {
  const uri = fileData.fileUri?.trim();
  if (!uri) {
    throw new Error('file URI is empty');
  }
  const mimeType = fileData.mimeType?.trim().toLowerCase() ?? '';
  if (mimeType.startsWith('image/')) {
    return {type: 'image', data: '', mimeType, uri};
  }

  const displayName = fileData.displayName?.trim() ?? '';
  return {
    type: 'resource_link',
    name: displayName === '' ? resourceName(uri) : displayName,
    uri,
    ...(mimeType === '' ? {} : {mimeType}),
  };
}

function decodeBase64(value: string): Uint8Array {
  if (
    value.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      value,
    )
  ) {
    throw new Error('inline data is not valid base64');
  }
  return Buffer.from(value, 'base64');
}

function resourceName(uri: string): string {
  try {
    const name = posix.basename(new URL(uri).pathname.trim());
    return name === '' || name === '.' || name === '/' ? 'resource' : name;
  } catch {
    return 'resource';
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

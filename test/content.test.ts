import {createHash} from 'node:crypto';

import {describe, expect, it} from 'vitest';

import {
  convertPromptContent,
  prependInstructions,
  type AdkPart,
} from '../src/index.js';

describe('convertPromptContent', () => {
  it('preserves ordered text, image, audio, and generic inline data', () => {
    const data = Buffer.from('hello').toString('base64');
    const blocks = convertPromptContent({
      parts: [
        {text: ' first '},
        {inlineData: {data, mimeType: ' IMAGE/PNG '}},
        {inlineData: {data, mimeType: 'audio/wav'}},
        {inlineData: {data, mimeType: 'application/pdf'}},
      ],
    });

    expect(blocks).toEqual([
      {type: 'text', text: ' first '},
      {type: 'image', data, mimeType: 'image/png'},
      {type: 'audio', data, mimeType: 'audio/wav'},
      {
        type: 'resource',
        resource: {
          blob: data,
          mimeType: 'application/pdf',
          uri: `urn:adk:inline:${createHash('sha256').update('hello').digest('hex')}`,
        },
      },
    ]);
  });

  it('maps image URIs and named or inferred resource links', () => {
    expect(
      convertPromptContent({
        parts: [
          {
            fileData: {
              fileUri: 'gs://bucket/image.png',
              mimeType: ' IMAGE/PNG ',
            },
          },
          {
            fileData: {
              fileUri: 'https://example.test/docs/report.pdf?version=1',
              mimeType: 'application/pdf',
            },
          },
          {
            fileData: {
              fileUri: 'custom value',
            },
          },
        ],
      }),
    ).toEqual([
      {
        type: 'image',
        data: '',
        mimeType: 'image/png',
        uri: 'gs://bucket/image.png',
      },
      {
        type: 'resource_link',
        name: 'report.pdf',
        uri: 'https://example.test/docs/report.pdf?version=1',
        mimeType: 'application/pdf',
      },
      {type: 'resource_link', name: 'resource', uri: 'custom value'},
    ]);
  });

  it('skips blank text without silently accepting an empty prompt', () => {
    expect(
      convertPromptContent({parts: [{text: '  '}, {text: 'kept'}]}),
    ).toEqual([{type: 'text', text: 'kept'}]);
    expect(() => convertPromptContent({parts: [{text: '  '}]})).toThrow(
      'prompt content is empty',
    );
  });

  it.each([
    [undefined, 'prompt content is empty'],
    [{}, 'prompt content is empty'],
    [{parts: []}, 'prompt content is empty'],
    [{parts: [{}]}, 'part has no supported content field'],
    [
      {parts: [{text: 'x', inlineData: {data: 'eA=='}}]},
      'multiple content fields',
    ],
    [{parts: [{functionCall: {name: 'tool'}}]}, 'unsupported ADK content'],
    [{parts: [{inlineData: {}}]}, 'inline data is empty'],
    [{parts: [{inlineData: {data: 'not base64'}}]}, 'not valid base64'],
    [{parts: [{fileData: {}}]}, 'file URI is empty'],
  ] satisfies [unknown, string][])(
    'rejects malformed content %#',
    (content, message) => {
      expect(() =>
        convertPromptContent(content as {parts?: readonly AdkPart[]}),
      ).toThrow(message);
    },
  );
});

describe('prependInstructions', () => {
  it('prepends normalized instructions and preserves media blocks', () => {
    const prompt = [
      {type: 'image' as const, data: 'eA==', mimeType: 'image/png'},
    ];
    const result = prependInstructions('  Be precise.  ', prompt);

    expect(result).toEqual([
      {type: 'text', text: 'Be precise.\n\nUser message:\n'},
      ...prompt,
    ]);
    expect(result).not.toBe(prompt);
  });

  it('returns a copy when instructions are blank', () => {
    const prompt = [{type: 'text' as const, text: 'hello'}];
    const result = prependInstructions(' ', prompt);

    expect(result).toEqual(prompt);
    expect(result).not.toBe(prompt);
  });
});

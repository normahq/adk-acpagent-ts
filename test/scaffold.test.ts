import {describe, expect, it} from 'vitest';

import * as packageExports from '../src/index.js';

describe('package scaffold', () => {
  it('loads the public ESM entry point', () => {
    expect(packageExports).toBeTypeOf('object');
  });
});

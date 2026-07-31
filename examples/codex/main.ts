import {reportExampleError, runProviderExample} from '../shared.js';

void runProviderExample([
  'npx',
  '-y',
  '@normahq/codex-acp-bridge@latest',
]).catch(reportExampleError);

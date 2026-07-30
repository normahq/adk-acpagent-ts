import {reportExampleError, runProviderExample} from '../shared.js';

void runProviderExample([
  'npx',
  '-y',
  '@agentclientprotocol/claude-agent-acp',
]).catch(reportExampleError);

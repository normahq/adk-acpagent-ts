import {reportExampleError, runProviderExample} from '../shared.js';

void runProviderExample(['npx', '-y', '@agentclientprotocol/codex-acp']).catch(
  reportExampleError,
);

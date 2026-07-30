import {reportExampleError, runProviderExample} from '../shared.js';

void runProviderExample(['npx', '-y', 'pi-acp']).catch(reportExampleError);

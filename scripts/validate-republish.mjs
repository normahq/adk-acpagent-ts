import {readFile} from 'node:fs/promises';

const packageJson = JSON.parse(
  await readFile(
    new globalThis.URL('../package.json', import.meta.url),
    'utf8',
  ),
);
const expected = {
  repository: 'normahq/adk-acpagent-ts',
  ref: 'refs/heads/main',
  packageName: '@normahq/adk-acpagent',
  packageVersion: '0.1.0',
};
const actual = {
  repository: globalThis.process.env.GITHUB_REPOSITORY,
  ref: globalThis.process.env.GITHUB_REF,
  sha: globalThis.process.env.GITHUB_SHA,
  expectedSha: globalThis.process.env.EXPECTED_SHA,
  packageName: packageJson.name,
  packageVersion: packageJson.version,
};
const errors = [];

for (const key of ['repository', 'ref', 'packageName', 'packageVersion']) {
  if (actual[key] !== expected[key]) {
    errors.push(
      `${key} ${JSON.stringify(actual[key])} does not match ${JSON.stringify(expected[key])}.`,
    );
  }
}
if (!/^[0-9a-f]{40}$/.test(actual.expectedSha ?? '')) {
  errors.push('EXPECTED_SHA must be a full lowercase Git commit SHA.');
} else if (actual.sha !== actual.expectedSha) {
  errors.push(
    `workflow SHA ${JSON.stringify(actual.sha)} does not match approved SHA ${JSON.stringify(actual.expectedSha)}.`,
  );
}

if (errors.length > 0) {
  for (const error of errors) {
    globalThis.console.error(error);
  }
  globalThis.process.exitCode = 1;
} else {
  globalThis.console.log(
    `Republish source ${actual.repository}@${actual.sha} is approved for ${actual.packageName}@${actual.packageVersion}.`,
  );
}

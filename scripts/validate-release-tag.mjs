import {readFile} from 'node:fs/promises';

const packageJson = JSON.parse(
  await readFile(
    new globalThis.URL('../package.json', import.meta.url),
    'utf8',
  ),
);
const expectedTag = `v${packageJson.version}`;
const actualTag =
  globalThis.process.env.GITHUB_REF_NAME ?? globalThis.process.argv[2];

if (actualTag !== expectedTag) {
  globalThis.console.error(
    `Release tag ${JSON.stringify(actualTag)} does not match package version ${JSON.stringify(expectedTag)}.`,
  );
  globalThis.process.exitCode = 1;
} else {
  globalThis.console.log(`Release tag ${actualTag} matches package version.`);
}

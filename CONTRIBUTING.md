# Contributing

## Development

Use Node.js 22 or newer and npm.

```sh
npm ci
npm run check
```

`npm run check` verifies formatting, ESLint, strict TypeScript, unit and
subprocess tests with coverage, TypeDoc, the build, a packed-tarball consumer,
and the npm package allowlist.

Provider integration tests are intentionally opt-in:

```sh
ACPAGENT_OPENCODE_COMMAND_JSON='["opencode","acp"]' npm test
ACPAGENT_CODEX_COMMAND_JSON='["npx","-y","@normahq/codex-acp-bridge@latest"]' npm test
```

Use `ACPAGENT_INTEGRATION_CWD` to select the test workspace and
`ACPAGENT_INTEGRATION_PROMPT` to replace the smoke prompt.

## Changes

- Add or update tests for behavior changes.
- Preserve the public ESM export boundary in `src/index.ts`.
- Keep diagnostics structural: do not log prompt text, encoded media,
  resource URIs, or raw protocol payloads.
- Maintain compatibility with the declared `@google/adk` peer range and stable
  ACP v1 SDK.
- Update documentation and the changelog for user-visible changes.

Open a focused pull request and describe verification performed. Breaking API
changes require a new major version.

# Provider examples

Build the package and examples:

```sh
npm run build
npx tsc -p examples/tsconfig.json
```

Run one from the generated `.examples-dist` directory:

```sh
node .examples-dist/opencode/main.js "Inspect the repository"
node .examples-dist/codex/main.js "Summarize the tests"
node .examples-dist/claude/main.js "Find the public API"
node .examples-dist/pi/main.js "Explain the session lifecycle"
```

Set `ACP_WORKING_DIRECTORY` to select the provider workspace. Each provider
must be installed or downloadable and authenticated separately. The examples
route provider stderr to the terminal and close the subprocess after the run
or on `SIGINT`/`SIGTERM`.

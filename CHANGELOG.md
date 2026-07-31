# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and releases follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- Switched the documented and runnable Codex provider command to
  `@normahq/codex-acp-bridge`.
- Moved the canonical package to `@normahq/adk-acpagent` and repository to
  `normahq/adk-acpagent-ts`.

## [0.1.0] - 2026-07-30

### Added

- ESM-only `AcpAgent` and asynchronous `createAcpAgent()` factory for Google
  ADK TypeScript 1.4.
- Persistent ACP v1 subprocess client with session multiplexing, cancellation,
  permission routing, update ordering, and graceful shutdown.
- Session create, reuse, stale-session resume, configuration, cwd and metadata
  overrides, MCP forwarding, instructions, plan state, and final output state.
- Structured prompt and streamed ACP-to-ADK event conversion.
- Provider-neutral structured error helpers.
- Deterministic subprocess tests, opt-in provider tests, generated TypeDoc, and
  packed-tarball consumer validation.

[Unreleased]: https://github.com/normahq/adk-acpagent-ts/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/normahq/adk-acpagent-ts/releases/tag/v0.1.0

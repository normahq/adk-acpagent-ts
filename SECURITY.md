# Security Policy

## Reporting a vulnerability

Report security issues privately through a
[GitHub security advisory](https://github.com/baldaworks/adk-acpagent-js/security/advisories/new).
Do not open a public issue.

Include the affected package version, impact, reproduction steps, Node.js and
provider versions, and relevant ACP behavior. Remove credentials, prompt
content, customer data, and access tokens from reports and logs.

## Supported versions

Security fixes target the latest published release. Older release lines may
not receive fixes.

## Runtime boundary

This package starts the command supplied by the application with the supplied
working directory. Treat provider commands, MCP servers, permission decisions,
and provider stderr as privileged inputs. Pin dependencies in production,
grant the subprocess only the filesystem and network access it needs, and
never route untrusted strings through a shell.

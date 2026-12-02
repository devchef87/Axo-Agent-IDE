# Security

## Data

Axo processes no customer data. It is internal development and operations tooling: it runs AI coding agents on
Motovizion's own machines and servers against Motovizion's own repositories.

Motovizion's company-wide security and data-handling statement is at
https://github.com/Motovizion-Inc/Diligence/blob/main/SECURITY-AND-DATA.md.

## How Axo is secured

- **Local-only listeners.** Every node binds to `127.0.0.1`. Remote nodes are reached only through SSH tunnels
  opened by the desktop app with the operator's own SSH keys.
- **Bearer tokens.** Each node generates a random token on first start (`~/.axo/node.token`, mode 0600). Every
  HTTP and WebSocket request must present it.
- **Scoped agent tokens.** Each agent gets a token derived for its own ID, so the `axo` CLI can only act as that
  agent (it cannot send messages as, or rotate, another agent).
- **Mobile devices.** Phones get per-device tokens that are individually revocable and limited to an allowlist
  of chat routes. The optional mobile listener binds only to the machine's Tailscale address.
- **No secrets in the repository.** Credentials (Claude login, SSH keys, node tokens) live on each machine and
  are never committed. The repository is scanned with gitleaks and trufflehog.
- **Agent environment.** Agent processes get a clean environment: inherited session variables are removed
  (and `ANTHROPIC_API_KEY` too, unless API-key auth is explicitly configured), and only Axo's own identity
  variables are added.

## Reporting a vulnerability

Email security concerns to Motovizion Inc. through the contact listed in the diligence data room. Please do not
open a public issue.

# Axo

**An operating system for teams of AI coding agents.** Axo runs many Claude Code agents at once, across a laptop and any number of servers, and gives them what a real engineering team has: roles, owned files, a way to ask each other questions, long-running jobs that report back, scheduled work, and a shared written record of the project that every new agent is briefed from.

It is the platform Motovizion's products are built and operated on. One engineer directs the agents; Axo keeps them coordinated, keeps their context fresh, and keeps the reasoning behind each system written down as the work happens.

![Axo: agents across a laptop and four servers in one window](docs/images/axo-fleet.png)

> Proprietary. © Motovizion Inc. All rights reserved. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md); security and data handling in [SECURITY.md](SECURITY.md).
>
> History consolidated from Motovizion internal development repositories for review. Original history available on request.

---

## At a glance

| | |
|---|---|
| **What it is** | Desktop app (Electron, macOS) + a server process (`axo-node`) that runs on the laptop and on every Linux server, + an `axo` CLI agents use to coordinate, + an Android client |
| **Agent engine** | The Claude Code CLI, driven as long-lived `stream-json` processes. Axo adds coordination, memory and lifecycle on top; it does not re-implement the agent |
| **Language** | TypeScript end to end (Node 22 native type stripping, ESM). About 22K lines across six packages |
| **Storage** | SQLite via `node:sqlite` on each node. No native modules, so the node deploys as one file |
| **Network** | Every node binds to `127.0.0.1`, bearer-token auth. Remote nodes are reached over SSH tunnels; phones over Tailscale with per-device tokens |
| **Tests** | `node:test` against a fake `claude` binary and a fake `ssh`, so the full runtime, rotation, coordination and remote-deploy paths are tested without spending tokens |

---

## What it does

**Fleet of agents, one window.** Every project shows its teams and agents in a sidebar grouped by server. Chats run side by side in split panes. An agent keeps the same identity forever: its process can crash, be reaped when idle, or be restarted with the node, and the next message resumes the same Claude session under the same ID.

**Teams, worktrees and file ownership.** A team is one goal with a set of agents. Git projects give each team its own worktree and branch; an agent can get its own per-agent worktree for risky parallel work. Each agent can own a set of file globs. A `PreToolUse` hook (the *knock* hook) checks every Write/Edit against the scopes of the agent and its teammates and blocks writes into someone else's files with a message telling the agent who to ask.

**Agents talk to each other.** `axo ask <agent>` blocks until the other agent answers; `axo tell` hands off without waiting. Addressing works across teams and across servers (`name@server`), relayed by the desktop app. Threads persist, replies are matched to the exact turn that read the question, a rate-based loop breaker pauses runaway pairs, and a deadlock guard follows the whole wait chain.

**Long jobs and scheduled work.** `axo watch "<command>"` runs a build, test suite, training run or deploy detached from the agent. It survives the agent's turn ending and the node restarting, and wakes the agent by ID with the exit code and the tail of the output. `--until` polls a condition; `--cron` and `--every` send an agent a message on a schedule.

**A living record of every project (the Journalist).** A background model (Haiku, through the same CLI, isolated in an empty working directory) watches every turn and maintains:
- a **state doc per agent**: mission, plan, what it is doing now, decisions, files, open threads, standing user instructions;
- a **project map**: what lives where and the current state of each area;
- a **decision log**, de-duplicated by meaning.

Every agent is spawned with these in its system prompt, so a new agent joins already briefed and nobody re-explains the project.

**Context rotation without losing the thread.** Long sessions degrade. Axo watches for real trouble (a token ceiling, runaway token velocity, or two independent degradation signals such as tool loops, collapsing output, or repeated truncation) and hot-swaps the agent at a turn boundary: a forked copy of the session writes a handoff brief, a fresh process under the same agent ID is warmed up with it, and the Journalist verifies the successor understood the task before the swap. If verification fails twice, the swap is cancelled and the old session keeps running. In the chat it shows as a single divider.

**Workspace.** File tree with git status, CodeMirror editor tabs, image/video/PDF viewers, diff and merge view for team branches, and PTY terminals on any node.

**Remote servers.** A wizard picks a host from `~/.ssh/config`, runs a preflight (OS, Node ≥ 22.13, `claude` installed and logged in, git, disk, systemd), deploys the node and CLI, installs a `systemd --user` service, and opens a supervised SSH tunnel. Agents on servers keep running when the laptop sleeps; the UI replays missed events on reconnect. Node updates wait until no agent is mid-turn.

**Mobile.** Axo Mobile (Android, Expo) pairs with a node by QR code, gets its own revocable device token, and chats with any agent over Tailscale.

---

## Architecture

```
┌──────────────────────── Axo.app (Electron) ─────────────────────────┐
│  main process                                                       │
│   ├─ NodeManager   starts/attaches the detached local node,         │
│   │                SSH tunnels + preflight + deploy for servers     │
│   ├─ Relay         carries cross-server InnerChat between outboxes  │
│   └─ hands the renderer [{nodeKey, baseUrl, token}]                 │
│  renderer (React UI) ── HTTP + WS ──┬── local node  127.0.0.1:31500 │
│                                     ├── tunnel → server A           │
│                                     └── tunnel → server B           │
└─────────────────────────────────────────────────────────────────────┘
          Axo Mobile ── Tailscale + device token ──┘

axo-node  (one bundled file: macOS locally, Linux on servers)
 ├─ AgentRuntime   long-lived `claude` processes, delivery queue, turns, resume, interrupt, idle reaping
 ├─ Parser         stream-json → structured feed items, usage, context
 ├─ Teams          projects, teams, worktrees, knock hook + scope checks, merges
 ├─ InnerChat      ask / tell, threads, loop breaker, deadlock guard, cross-node outbox
 ├─ Watches        detached jobs, `until` checks, cron / interval schedules
 ├─ Journalist     state docs, project map, decision log, team briefs (headless Haiku)
 ├─ Rotator        triggers, handoff interview, warm-up, verification, hot-swap, fork
 ├─ Files/Terminal file API, fs watcher, git status/diff, PTY shells (python3 pty, no native module)
 ├─ Devices        mobile device tokens, optional Tailscale listener
 └─ Store          SQLite (node:sqlite), bounded retention
```

**How a message flows.** UI → `POST /api/agents/:id/message` → `AgentRuntime.deliver()` (the single entry point for anything sent to an agent; messages arriving mid-turn are queued and combined at the next boundary) → one JSONL line on the `claude` process's stdin → stream-json on stdout → `parser.ts` turns it into feed items and usage → persisted in SQLite and broadcast on `/ws` with a sequence number, so a reconnecting client replays exactly what it missed. At the turn boundary (`result`), the Journalist, InnerChat and Rotator are notified through `turn-end` events.

The full design, with the verified Claude Code behaviours it depends on, is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Repository layout

```
packages/
  protocol/   Wire types shared by every package (types only). Every REST route and WS event is declared here first.
  core/       axo-node: runtime, store, REST + WS API, and every subsystem above. Bundles to dist/axo-node.mjs.
  ui/         React 19 + Vite + Tailwind 4 + Zustand renderer. Keyed by nodeKey everywhere; never assumes one node.
  app/        Electron shell: local node lifecycle, SSH remote nodes, relay, packaging.
  cli/        The `axo` CLI on every agent's PATH (who, ask, tell, watch, status, rotate).
  mobile/     Axo Mobile: Expo / React Native Android client.
docs/
  ARCHITECTURE.md   design and behaviour of each subsystem
  images/           screenshots
  MOBILE.md         mobile pairing, device tokens and network model
scripts/merge.sh    merge a team branch into main only if tests and build pass
scripts/third-party-notices.mjs   regenerate THIRD_PARTY_NOTICES.md from the lockfiles
CLAUDE.md           standing instructions every agent working on Axo itself is given
```

Each `packages/*/test/` directory holds that package's tests. `packages/core/test/fixtures/fake-claude.mjs` is a stand-in for the Claude CLI whose behaviour is driven by keywords in the message, so tests can exercise crashes, interrupts, compaction, slow turns and tool calls deterministically.

---

## Running it

Requirements: Node ≥ 22.13, the Claude Code CLI (`claude`) installed and logged in, git, python3 (for terminals).

```sh
npm install
npm test              # typecheck + core, ui and app test suites (no tokens spent)
npm run app           # build everything and launch the desktop app
npm run node          # run axo-node from source on :31500
npm run dev:ui        # Vite on :5199 (pair with `npm run dev -w @axo/app`)
```

`packages/core/scripts/e2e-real.ts` is an opt-in end-to-end check against the real Claude CLI (spends tokens; not part of `npm test`).

State lives in `~/.axo/` on each machine (database, node token, deployed binaries). Per-project context lives in `<project>/.axo/` and is excluded from git through `.git/info/exclude`; Axo never edits a project's `CLAUDE.md` or `.gitignore`.

---

## Design principles

1. **The process can die; the session can't.** Identity, conversation and working state live on disk. `--resume` brings everything back.
2. **Agent IDs are permanent.** Never keyed by session or process, so watches, threads and rotations never need remapping.
3. **Use the agent's own features.** Hooks, skills, subagents, MCP and compaction come from Claude Code; Axo coordinates rather than re-implements.
4. **Rotation must be invisible.** If a successor can't prove it is caught up, the swap is cancelled.
5. **Remote from day one.** The laptop is just another node speaking the same protocol.
6. **Bounded data.** Feeds, usage and logs all have retention rules.
7. **Coordination by hooks, not prompts.** Agents run with full permissions; ownership is enforced at the tool call.

---

## Status

Axo is in daily production use. It runs development and operations across Motovizion's servers and products.

| Area | Status |
|---|---|
| Agent runtime, resume, interrupt, idle reaping | Shipping |
| Teams, worktrees, scope locks (knock hook), merges | Shipping |
| InnerChat (local and cross-server), watches, cron schedules | Shipping |
| Journalist (state docs, project map, decisions) | Shipping |
| Context rotation (hot-swap, verification, fork) | Shipping; context-fullness trigger disabled because Claude Code's own compaction handles it |
| Editor, diff/merge, terminals | Shipping |
| Remote servers (wizard, preflight, deploy, tunnels, replay, updates) | Shipping |
| Axo Mobile (Android) | Shipping, sideloaded |
| macOS packaging (signing and notarization configured), node self-update | Shipping; desktop app auto-update not yet wired |

---

## Roadmap

Axo was built for a single operator. The roadmap is what it would take to make it the working method of a full AI engineering team.

**1. Multi-engineer teams**
- Per-user identity on every node (today a node has one owner token), with roles for who can create, steer and stop agents.
- Shared nodes: several engineers' agents on the same server, each with their own projects and visibility rules.
- Attribution of every message, approval and merge to a person.

**2. Governance and audit**
- Exportable audit trail: every agent action, file write, scope denial, merge and rotation, already captured in the feed, exported to a central store.
- Approval gates as configuration: actions that require a human (deploys, merges to protected branches, spend) declared per project, enforced by the same hook mechanism as scope locks.
- Per-team and per-agent cost budgets with alerts, extending the Journalist's existing daily cap.

**3. Private and alternative models**
- Run agents and the Journalist on privately hosted models (for example the Axom runtime) for workloads where code or data must not leave owned hardware.
- Model policy per project: which models an agent may use for which repositories.

**4. Engineering-system integration**
- Pull requests and CI as first-class: a team branch opens a PR, CI results arrive as a watch, review comments are delivered to the owning agent.
- Issue-tracker intake: a ticket becomes a team with a goal and a brief.
- Onboarding from the record: a new engineer gets a generated walkthrough from the project map and decision log.

**5. Platform reach**
- Linux and Windows desktop builds (the node already runs on Linux).
- iOS client alongside Android.
- Web client for read-only fleet visibility.

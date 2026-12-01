# Axo architecture

How Axo is built and why. The [README](../README.md) is the overview; this document goes subsystem by subsystem. Code references are relative to `packages/`.

---

## 1. Principles

1. **Claude Code is the agent.** Axo drives the `claude` CLI and relies on its own features (hooks, skills, subagents, MCP, compaction) instead of rebuilding them. Axo's job is coordination, memory and lifecycle.
2. **The process can die; the session can't.** A `claude` process can be killed or crash at any time. The agent's identity, conversation (Claude session ID) and working state live on disk, and `--resume` brings everything back.
3. **Stable identity.** An agent's ID never changes: not on resume, not on rotation, not on restart. Watches, threads and handoffs point at the ID and never need remapping.
4. **Rotation is invisible.** A rotation must never lose the agent's plan or context. If the replacement can't prove it is caught up, the rotation is cancelled.
5. **Remote is built in.** The local machine is just another node. The UI talks to every node, including the local one, through the same protocol.
6. **Bounded data.** Every feed, ledger and log has a size limit or retention rule.
7. **Agents run with full permissions** (`--permission-mode bypassPermissions`). Coordination is enforced at the tool call through hooks, not through permission prompts.
8. **Don't touch user files.** Axo never writes into a project's `CLAUDE.md` or `.gitignore`. Context goes in through the system prompt; Axo's files live under `<project>/.axo/`, excluded from git via `.git/info/exclude`.

---

## 2. Topology

```
┌──────────────────────── Axo.app (Electron, macOS) ────────────────────────┐
│  main process  (app/src)                                                  │
│   ├─ node-manager.ts  starts/attaches the detached local node; SSH        │
│   │                   tunnels, preflight and deploy for remote nodes      │
│   ├─ relay.ts         moves cross-node InnerChat between node outboxes    │
│   └─ preload.ts       hands the renderer [{nodeKey, baseUrl, token}]      │
│  renderer (ui/src) ── HTTP + WS ──┬── local node   127.0.0.1:31500        │
│                                   ├── ssh -L tunnel → server A            │
│                                   └── ssh -L tunnel → server B            │
└───────────────────────────────────────────────────────────────────────────┘
       Axo Mobile (mobile/) ── Tailscale listener + device token ──┘
```

- **One codebase, two roles.** `core` bundles (esbuild) into a single `axo-node.mjs`. Locally the app runs it as a **detached background process**, so closing the window does not stop local agents. On a server it runs as a `systemd --user` service (or `nohup` + pidfile where systemd isn't available).
- **No native modules** in core, so the same file runs on macOS and Linux: storage is `node:sqlite`, terminals use python3's `pty` module as a helper.
- **Port** 31500. **Home** `~/.axo/`.
- **Auth.** Each node creates `~/.axo/node.token` (mode 0600) on first start. Every HTTP and WS request carries `Authorization: Bearer <token>`. Nodes bind to `127.0.0.1` only; remote access is through SSH tunnels. Each agent gets its own scoped token (`util/agent-token.ts`) so the CLI can only act as itself. Phones get revocable per-device tokens and reach the node through an opt-in listener on the machine's Tailscale address (`core/src/devices/`).

---

## 3. Agent runtime (`core/src/runtime/`)

### 3.1 Process model

Each live agent is one long-lived process:

```
claude -p --input-format stream-json --output-format stream-json --verbose \
  --include-partial-messages \
  --session-id <uuid> | --resume <uuid>
  --permission-mode bypassPermissions \
  --append-system-prompt "<introducer output>" \
  --settings <knock hook + env> \
  --disallowedTools AskUserQuestion \
  --model <model> [--effort <level>]
```

Verified Claude Code behaviours this relies on (also recorded in `CLAUDE.md`):

- The process stays alive across turns. Each turn is one JSONL `{"type":"user",…}` line on stdin; `result` marks the turn boundary; `system/init` is re-emitted each turn.
- `--session-id <uuid>` is honoured; `--resume <uuid>` continues the same session ID.
- Interrupt is a stream-json `control_request` with subtype `interrupt`. Claude answers with a `control_response`, then a `result` with subtype `error_during_execution`, and the process stays alive. If the interrupt is ignored, Axo escalates to SIGINT, then SIGKILL; the session resumes on the next message.
- `AskUserQuestion` can't work in `-p` mode, so it is disallowed and the system prompt tells agents to ask in plain text.

Lifecycle rules (`agent-runtime.ts`):

- **Single entry point.** Everything sent to an agent (user, teammate, watch, schedule, rotation) goes through `AgentRuntime.deliver()`. Messages that arrive mid-turn are queued and combined into one turn at the boundary. Messages in flight when a process dies before Claude starts are re-queued.
- **Process death** (crash, node restart, idle reaping) marks the agent `asleep`. The next message respawns it with `--resume`, same ID, same session. If the session file is missing on this machine, it starts a fresh session instead of crash-looping.
- **Idle reaping.** An agent with no turns for 30 minutes (configurable) is sent SIGTERM to free memory and resumed transparently. On start, the node kills orphaned `claude` processes from a previous run and normalizes statuses.
- **Clean environment.** Every child gets `AXO_AGENT_ID`, `AXO_AGENT_NAME`, `AXO_NODE_URL`, its agent token, and a `PATH` with the `axo` CLI. Inherited agent identity and session variables are stripped. Subscription login is used by default (`ANTHROPIC_API_KEY` removed); servers use `claude login` or `CLAUDE_CODE_OAUTH_TOKEN`.
- **Settings changes** made mid-turn recycle the process at the next boundary.

### 3.2 Parsing the stream (`parser.ts`)

A pure function from stream-json lines to actions:

| stream-json | Axo |
|---|---|
| `system/init` | session ID, model, tools, cwd |
| `stream_event` text deltas | live streaming text in the feed |
| `assistant` text / `tool_use` blocks | structured feed items |
| `user` `tool_result` blocks | paired with the matching `tool_use`: result, error flag, Edit diffs, images |
| `assistant.message.usage` | context tokens = input + cache_read + cache_creation |
| `system/compact_boundary` | compaction counter |
| `result` | turn end: cost, duration, `is_error` |
| `rate_limit_event` | surfaced in the UI |

### 3.3 States

`asleep` (no process, resumable) → `starting` → `idle` (waiting for input) → `working` (in a turn) → `idle` …
Also `rotating`, `error`, and `stopped` (user stopped it; it stays in the team until deleted).

---

## 4. Data

### 4.1 Node database (`core/src/store/db.ts`, SQLite at `~/.axo/axo.db`)

| Table | Holds |
|---|---|
| `projects`, `teams`, `agents` | the fleet: paths, branches, worktrees, roles, models, scopes, instructions, current session |
| `sessions` | one row per Claude session an agent has had (generation, end reason, token totals, compactions) |
| `feed` | the chat timeline: text, tool calls and results, InnerChat, watch results, rotation dividers |
| `usage` | per-turn token and cost records |
| `watches` | detached jobs and schedules |
| `ic_threads`, `ic_turns`, `ic_outbox`, `ic_inbox` | InnerChat threads, turns, and the cross-node relay queues |
| `devices` | paired phones and their token hashes |

Retention is enforced in the store: the feed keeps a fixed number of items per agent, usage is bounded, relay outboxes expire.

### 4.2 Per-project files (`<project>/.axo/`, git-excluded)

```
.axo/context/map.md               project map (Journalist)
.axo/context/decisions.md         decision log, de-duplicated (Journalist)
.axo/context/teams/<team>.md      team brief: goal, members, current state
.axo/state/<agent>.md             live working state per agent (Journalist; user-editable)
.axo/handoffs/<agent>/<n>.md      flat handoff ledger, last 10 kept
.axo/worktrees/<team>[--<agent>]  team and per-agent worktrees
.axo/uploads/                     files attached in chat
```

They live inside the project so agents can read them by path and they move with the project.

---

## 5. Teams, worktrees and scope locks (`core/src/teams/`)

A **team** is one goal with a set of agents. Modes:

| Mode | When | Workdir |
|---|---|---|
| `worktree` (default for git projects) | normal work | `.axo/worktrees/<team>` on its own branch, created from the base branch |
| `shared` | must work on the main checkout (for example, live server config) | project path |
| `direct` | not a git repo | project path |

- **Per-agent worktrees** for risky parallel work, with a "merge into team branch" action.
- **Setup command** (for example `npm ci`) runs as a team-level watch when a worktree is created.
- **Merge view** shows the team branch diff against base and merges it (`merge.ts`); `scripts/merge.sh` does the same from the shell and refuses to push if tests or the build fail.

**Scope locks** (`scope.ts`, `bin.ts`):
- Each agent may own a list of globs relative to its team workdir.
- The **knock hook** (`PreToolUse` on Write/Edit/MultiEdit/NotebookEdit) is a small shell script that forwards Claude's tool payload to `POST /api/knock` with `curl`, so no Node startup per call. The node converts absolute paths to workdir-relative ones and checks (1) is the path inside my scope, if I have one; (2) is it inside a teammate's scope.
- A denial returns a reason the agent can act on: `src/api/** is owned by backend-1; ask them via axo ask backend-1`.
- **Failure policy:** if the node can't be reached, the write is allowed and logged. Bash is not hooked; file tracking for Bash comes from git status.

---

## 6. Context systems

### 6.1 Introducer (`runtime/system-prompt.ts`)

The system prompt is built at spawn time with a fixed budget per section (16K characters total):

1. Identity: name, role, team, node, workdir, branch, scope, teammates.
2. How to work in Axo: the `axo` CLI, long jobs through watches, scope rules, plain-text questions.
3. Project map, recent decisions and team brief (Journalist).
4. The agent's own state doc.
5. The handoff brief, after a rotation.

### 6.2 Journalist (`core/src/journalist/`)

Runs headless (`claude -p --model haiku --output-format json`) with an **empty temporary working directory**, so the user's `CLAUDE.md` and MCP configuration don't load into it.

- **After each meaningful turn** (debounced 20 s per agent; skipped for turns with no tool calls and no new user message) it rewrites `.axo/state/<agent>.md` incrementally from the previous doc plus a compact transcript of the turn. Sections: Mission, Plan, Now, Decisions, Files, Open threads, User instructions (verbatim). Malformed output is rejected rather than overwriting a good doc.
- **Every 10 minutes per project, if anything changed,** it updates `map.md` from the state docs and `git diff --stat`, and merges new decisions into `decisions.md`, de-duplicating by meaning.
- **On demand** it writes handoff briefs and team briefs.
- **Budget guard:** journalist spend is tracked separately with a daily cap (default $10). Past the cap, state docs stay at their last good version.

---

## 7. Rotation (`core/src/rotation/rotator.ts`)

### 7.1 Triggers

Checked only at turn boundaries, so no turn is killed mid-way.

| Trigger | Default | Notes |
|---|---|---|
| Token ceiling | 5M fresh tokens in the session | very large sessions make `--resume` unstable |
| Velocity | 1.5M tokens in 5 minutes | signals a runaway loop |
| Degradation | ≥ 2 independent signals | see below |
| Context pressure | disabled | Claude Code compacts its own context; context readings sit near 100% after compaction, so this would fire constantly |
| Manual | Refresh / Fork in the UI, `axo rotate` from the agent | |

**Degradation signals** are deliberately independent, so one root cause is never counted twice:
- **Loop:** the same tool with the same arguments 4+ times in the last 15 calls.
- **Output collapse:** assistant text per turn drops below 15% of the session baseline for 3 turns.
- **Edit failure streak:** 4+ consecutive failed Edit/Write calls (failing tests don't count; that's normal work).
- **Truncation:** two error results in a row.

Circuit breakers: a cooldown between automatic rotations, a per-hour cap, and a 6-hour pause after two failed automatic refreshes in a row.

### 7.2 Hot-swap

1. **Brief.** A healthy agent gets an exit interview: a **forked copy** of its session (`--fork-session --no-session-persistence`) writes the handoff, so the live session is untouched. A degraded agent's handoff is written by the Journalist from its state doc and recent transcript.
2. **Warm-up.** A new `claude` process (new session, **same agent ID**) starts with the system prompt, the handoff, recent exchanges and `git status`/`diff --stat`, and answers a hidden turn: current task, next action, open threads.
3. **Verify.** The Journalist compares that answer with the state doc and returns PASS or FAIL. On FAIL it retries once with a fuller brief; a second failure cancels the rotation, keeps the old process and notifies the user.
4. **Swap** at the boundary: queued messages go to the successor, the agent's current session is updated, the old process gets SIGTERM. Watches and InnerChat waits already point at the agent ID.
5. **UI:** one collapsed "refreshed" divider in the chat. Same name, same pane, same history.

**Fork** creates a new agent in the same team from this agent's state doc; the original keeps running.

---

## 8. InnerChat (`core/src/innerchat/`, `cli/`)

- `axo ask` blocks for the answer (kept under Claude's Bash-tool timeout; the CLI suggests `tell` for long waits). `axo tell` returns immediately; any reply arrives as a message.
- **Exact reply matching:** the runtime reports which message IDs each turn consumed, so the answer is the final text of the turn that read the question.
- **Identity from the environment:** the CLI sends the agent's own token, so an agent cannot speak as another.
- **Addressing:** `name` (same project), `name@team`, `name@server`.
- **Cross-node:** nodes never talk to each other. Each keeps an outbox; the desktop app reads it, delivers to the target node's `relay-in`, and acks on the origin. Answers travel back the same way. Messages wait in the outbox while the app is closed.
- **Safety:** a rate-based loop breaker (more than 20 messages between a pair in 10 minutes with no user message pauses the pair and notifies the user) and a deadlock guard that follows the whole wait chain (A→B→C→A).
- Threads are persisted, and InnerChat bubbles appear in both agents' feeds.

---

## 9. Watches and schedules (`core/src/watches/`)

- `axo watch "<cmd>"` writes a detached `run.sh` that records output and an exit file. Watches are re-armed when the node restarts and wake their agent **by ID** with the exit code and the last 4 KB of output.
- `--until "<check>"` polls a command until it exits 0.
- `--cron "<expr>"` / `--every <interval>` deliver a message to the agent on a schedule (`cron.ts`, no dependency, node-local time zone).
- The Watches view lists watches across nodes, tails output, cancels and re-runs.

---

## 10. Remote nodes (`app/src/remote.ts`, `ssh.ts`, `node-manager.ts`)

Adding a server:
1. Pick a host from `~/.ssh/config` or enter one. The system `ssh` is used with `ControlMaster`, keepalives and `ExitOnForwardFailure`.
2. **Preflight** over one SSH round trip: OS, `node ≥ 22.13`, `claude` installed and logged in, git, python3, free disk, systemd and linger, port availability, whether Axo is already deployed.
3. **Deploy** the node bundle and CLI to `~/.axo/bin/`, install a `systemd --user` unit (enabling linger when allowed; `nohup` + pidfile otherwise).
4. **Connect:** read the node token over SSH, open `ssh -N -L <freePort>:127.0.0.1:31500`, register the node in the renderer.

Lifecycle:
- A tunnel supervisor reconnects with backoff, including after the Mac wakes. Agents on the server are unaffected.
- On reconnect the UI calls `GET /api/events?since=<seq>` and replays what it missed.
- **Version check:** a node older than the app is updated in place; the update waits until no agent is mid-turn, then restarts and agents resume by session.
- An unexpected drop that doesn't heal raises a "server lost" notification; disconnecting removes the node from the UI but leaves it running.

---

## 11. Protocol (`protocol/src/index.ts`)

Every route and event is declared in `protocol` before it is implemented. REST at `/api/*`, one WebSocket at `/ws`. Events carry `{nodeId, seq, ts}`; `seq` lets clients replay.

**REST groups:** projects, teams (diff, merge, archive, brief), agents (message, interrupt, stop, refresh, fork, state, feed, diff, attachments, images, merge-into-team), InnerChat (ask, tell, who, threads, outbox, relay-in, peers), watches, knock, files (tree, read, write, raw, upload, rename, delete, search, git status, diff), terminals, devices, settings, usage, events, state, me, version.

**WS events** (about two dozen types): agent upsert/status/feed/turn/usage, rotation lifecycle, InnerChat turns, watch lifecycle, knock denials, journalist updates, team changes, file changes, terminal output.

---

## 12. UI (`ui/src`)

React 19, Vite, Tailwind 4, Zustand (one store per area), CodeMirror 6, xterm, pdf.js. Everything is keyed by `nodeKey`; the UI never assumes a single node.

```
┌ sidebar ──────────┬ main ─────────────────────────────────┬ agent drawer ┐
│ ▾ Local       ●   │ [Fleet] [Editor] [Watches]            │ Chat         │
│   ▾ project       │                                       │ State        │
│     ▾ team        │   split chat panes                    │ Files / diff │
│       backend-1 ● │                                       │ Config       │
│       ui-1      ● │                                       │ Actions      │
│ ▸ server-a    ●   ├───────────────────────────────────────┤              │
│ + server          │ terminal (⌘J)                         │              │
└───────────────────┴───────────────────────────────────────┴──────────────┘
```

- **Fleet:** split chat panes; feeds show text, grouped tool calls with inline Edit diffs, InnerChat bubbles, watch results and rotation dividers.
- **Agent drawer:** chat, the live state doc (editable; edits apply on the next turn), files touched and diff, config (model, effort, scope, instructions), and Refresh / Fork / Stop / Delete.
- **Editor:** file tree with git status, tabs, media and PDF viewers, diff view.
- **Project context:** the Journalist's map and decisions.
- **Watches**, **Servers**, command palette (⌘K), new agent (⌘N), and macOS notifications for agents waiting, questions, watches finishing, rotations aborting and servers disconnecting.
- Theme: semantic tokens with a WCAG AA contrast test (`ui/test/theme.test.ts`).

---

## 13. CLI (`cli/src/axo.ts`)

A single dependency-free file, deployed to every node and put on every agent's PATH.

```
axo who                         reachable agents: name, team, server, status, scope
axo ask <agent> "<msg>"         blocking question
axo tell <agent> "<msg>"        hand-off, returns immediately
axo watch "<cmd>" [--label L] [--timeout 2h]
axo watch --until "<check>"
axo watch --cron "<expr>" | --every <interval> --message "<msg>"
axo watches                     list my watches
axo rotate [--note]             request my own refresh at the next boundary
axo status                      identity, team, scope, active watches
```

---

## 14. Testing

- `node:test` everywhere; `npm test` runs typecheck plus the core, ui and app suites.
- **Fake Claude** (`core/test/fixtures/fake-claude.mjs`) emits real stream-json shapes; keywords in the message drive crashes, slow turns, interrupts, compaction, tool calls and recall, so lifecycle, delivery, rotation and InnerChat are tested deterministically without tokens.
- **Fake SSH** (`app/test/fixtures/fake-ssh.mjs`) drives the full remote-server lifecycle: preflight, deploy, tunnel, drop and heal, update.
- `core/scripts/e2e-real.ts` is an opt-in run against the real CLI: knock denial, `axo ask`, and a watch waking its agent.

---

## 15. Known limits

- **Single operator.** A node has one owner token; there is no per-user identity or role model yet (see the README roadmap).
- **Long-lived `-p` processes** may grow in memory over days; idle reaping and resume bound this.
- **Terminals** need python3 on the node (no native PTY module by design).
- **Desktop app** is macOS-only today; the node runs on macOS and Linux.

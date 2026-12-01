// Axo wire protocol — shared by core (node), ui, app and cli.
// Types only: always `import type` from here so nothing is loaded at runtime.

export const PROTOCOL_VERSION = 1;

// ── Entities ────────────────────────────────────────────────

export interface Project {
  id: string;
  name: string;
  path: string;
  isGit: boolean;
  baseBranch: string | null;
  setupCmd: string | null;
  createdAt: number;
}

export type TeamMode = 'worktree' | 'shared' | 'direct';

export interface Team {
  id: string;
  projectId: string;
  name: string;
  mode: TeamMode;
  branch: string | null;
  worktreePath: string | null;
  createdAt: number;
  archivedAt: number | null;
}

export type AgentStatus =
  | 'asleep'    // no process; resumable on next message
  | 'starting'  // process spawned, first turn not started yet
  | 'idle'      // process alive, waiting for input
  | 'working'   // mid-turn
  | 'rotating'  // hot-swap in progress
  | 'error'     // crash loop or unrecoverable; user action needed
  | 'stopped';  // user stopped it; stays in team until deleted

export interface Agent {
  id: string;               // permanent (ulid) — never changes
  projectId: string;
  teamId: string;
  name: string;
  role: string;
  model: string;
  effort: string | null;
  scopeGlobs: string[];
  instructions: string;
  workdir: string;
  status: AgentStatus;
  sessionId: string | null; // current Claude session
  generation: number;       // increments on each rotation
  queued: number;           // messages waiting for turn boundary
  contextTokens: number;    // latest context size
  contextWindow: number;
  sessionTokens: number;    // cumulative tokens this session
  compactions: number;
  lastError: string | null;
  createdAt: number;
  lastActiveAt: number;
  /** Start of the latest prose in the chat (agent reply or a message to it), for lists. Computed, never stored. */
  preview?: { text: string; ts: number; author: string | null } | null;
}

// ── Feed (chat timeline) ────────────────────────────────────

interface FeedBase { id: string; ts: number }

export type FeedItem =
  | (FeedBase & { kind: 'user'; text: string; author: string })        // author: 'user' | agent name | 'watch' | 'axo'
  | (FeedBase & { kind: 'text'; text: string })                        // assistant prose
  | (FeedBase & { kind: 'thinking'; text: string })                    // assistant reasoning (summarized thinking), shown dimmed and folded
  | (FeedBase & {
      kind: 'tool';
      tool: string;
      summary: string;
      input: Record<string, unknown>;
      status: 'running' | 'ok' | 'error';
      result?: string;
      durationMs?: number;
      images?: { id: string; mediaType: string }[]; // [ui] from the tool result; GET /agents/:id/images/:imageId
    })
  | (FeedBase & { kind: 'system'; level: 'info' | 'warn' | 'error'; text: string })
  | (FeedBase & { kind: 'rotation'; generation: number; reason: string; note: string | null }) // context refresh divider
  | (FeedBase & {
      kind: 'turn';
      isError: boolean;
      durationMs: number;
      costUsd: number;
      numTurns: number;
      interrupted?: boolean;
    });

export type FeedKind = FeedItem['kind'];

// ── Events (WS /ws, and GET /api/events?since=) ─────────────

export type NodeEvent =
  | { type: 'hello'; nodeId: string; version: string; seq: number; epoch: number }
  | { type: 'project:upsert'; project: Project }
  | { type: 'project:removed'; projectId: string }
  | { type: 'team:upsert'; team: Team }
  | { type: 'team:removed'; teamId: string }
  | { type: 'agent:upsert'; agent: Agent }
  | { type: 'agent:removed'; agentId: string }
  | { type: 'agent:feed'; agentId: string; item: FeedItem } // upsert by item.id
  | { type: 'agent:text-delta'; agentId: string; itemId: string; text: string; thinking?: true } // thinking: a streaming reasoning block
  | { type: 'rate-limit'; info: Record<string, unknown> }
  // ── journalist + rotation (Phase 3) ──
  | { type: 'journalist:updated'; projectId: string; agentId: string | null; doc: 'state' | 'map' | 'decisions' }
  | { type: 'rotation:started'; agentId: string; reason: string }
  | { type: 'rotation:completed'; agentId: string; generation: number }
  | { type: 'rotation:aborted'; agentId: string; reason: string; auto?: boolean }
  | { type: 'files:changed'; projectId: string; root: string; paths: string[] } // files (Phase 4)
  | CoordinationEvent; // phase 2, defined below

export type EventEnvelope = NodeEvent & { seq: number; ts: number; nodeId: string };

// ── REST ────────────────────────────────────────────────────

export interface NodeState {
  nodeId: string;
  version: string;
  build: string;           // bundle content hash ('dev' from source); see VersionInfo
  hostname: string;
  seq: number;
  epoch: number;
  projects: Project[];
  teams: Team[];
  agents: Agent[];
}

export interface CreateProjectReq { path: string; name?: string }
export interface CreateAgentReq {
  projectId: string;
  teamId?: string;
  name?: string;
  role?: string;
  model?: string;
  effort?: string;
  instructions?: string;
  task?: string;            // first message, sent immediately
  ownWorktree?: boolean;    // [core2] own worktree + branch off the team branch (SPEC §6 per-agent worktree)
}
export interface UpdateAgentReq { name?: string; model?: string; effort?: string | null; instructions?: string; scopeGlobs?: string[] }
export interface MessageReq { text: string; author?: string }
export interface FeedPage { items: FeedItem[]; hasMore: boolean }
export interface EventsPage { events: EventEnvelope[]; reset: boolean; seq: number; epoch: number }
export interface FsEntry { name: string; path: string; dir: boolean }

// ── journalist + rotation (Phase 3) ─────────────────────────

/** POST /agents/:id/refresh — fresh context, same agent/identity/chat. */
export interface RefreshReq { note?: string; mode?: 'interview' | 'journalist'; reason?: 'requested' } // reason: set when an agent asks via `axo rotate`
/** POST /agents/:id/fork — new agent in the same team, seeded with this agent's state. */
export interface ForkReq { name?: string; task?: string }
/** GET/POST /agents/:id/state */
export interface StateDoc { text: string; updatedAt: number }
/** GET /projects/:id/context */
export interface ProjectContext { map: string; decisions: string }

// ── Phase 2: teams, knock, InnerChat, watches, CLI (core2) ──
// Event types for this area are in `CoordinationEvent` (included in `NodeEvent`).

export interface CreateTeamReq {
  projectId: string;
  name: string;
  mode?: TeamMode;          // default: worktree for git projects, direct otherwise
  base?: string;            // worktree base ref; default project.baseBranch
  goal?: string;            // written to <project>/.axo/context/teams/<name>.md (the journalist's team brief)
}
export interface UpdateTeamReq { name?: string; goal?: string }
/** GET /api/teams/:id/brief */
export interface TeamBrief { text: string }
export interface ArchiveTeamReq { removeWorktree?: boolean }
export interface UpdateProjectReq { name?: string; baseBranch?: string | null; setupCmd?: string | null }

/** Body the knock hook forwards: Claude's PreToolUse payload, unchanged. */
export interface KnockReq { tool_name?: string; tool_input?: Record<string, unknown>; cwd?: string }
export interface KnockRes { allow: boolean; reason?: string; owner?: string; path?: string }

export type ChatTurnKind = 'ask' | 'tell' | 'answer';
export interface ChatTurn {
  id: string;
  threadId: string;
  fromId: string;
  fromName: string;
  toId: string;
  toName: string;
  kind: ChatTurnKind;
  text: string;
  ts: number;
}
export interface ChatThread {
  id: string;
  projectId: string;
  participants: { id: string; name: string }[];
  exchanges: number;        // ask + tell turns used (cap: maxExchanges)
  maxExchanges: number;
  status: 'open' | 'awaiting' | 'closed';
  createdAt: number;
  updatedAt: number;
}
export interface AskReq { to: string; message: string; timeoutMs?: number }
export interface AskRes {
  reply: string | null;     // null when timedOut
  timedOut: boolean;
  note?: string;
  threadId: string;
  exchangesRemaining: number;
}
export interface TellReq { to: string; message: string }
/** remote: sent to another server via the Axo app's relay; queued: that server is offline right now,
 *  so it waits in the outbox (up to 24h) and is delivered when it reconnects. */
export interface TellRes { delivered: true; threadId: string; exchangesRemaining: number; remote?: boolean; queued?: boolean }
export interface WhoEntry { id: string; name: string; role: string; team: string; status: AgentStatus; scope: string[]; you: boolean }
export interface WhoRes { you: string | null; agents: WhoEntry[]; servers?: PeerServer[] }  // servers: from the app (name@server)

export type WatchMode = 'command' | 'until' | 'cron';
export type WatchStatus = 'active' | 'delivered' | 'undeliverable' | 'cancelled';
export interface WatchResult {
  outcome: 'success' | 'failure' | 'timeout' | 'error';
  exitCode: number | null;
  summary: string;
  output: string;           // last 4KB
}
export interface Watch {
  id: string;
  agentId: string | null;   // null for team-level watches (worktree setup)
  agentName: string | null;
  teamId: string | null;
  label: string;
  mode: WatchMode;
  command: string;
  until: string;
  cwd: string;
  timeoutMs: number;
  status: WatchStatus;
  createdAt: number;
  finishedAt: number | null;
  result: WatchResult | null;
  // cron mode (null/'' / 0 otherwise). A cron watch stays 'active' until cancelled.
  schedule: string | null;  // '0 9 * * 1-5', '@daily', '@every 30m' (node's local time)
  message: string;          // sent to the agent on every run
  nextRunAt: number | null;
  lastRunAt: number | null;
  runs: number;
}
export interface CreateWatchReq {
  agentId?: string;         // required with the node token; implied by an agent token
  command?: string;
  until?: string;
  label?: string;
  timeoutMs?: number;       // default 30m, max 24h
  intervalMs?: number;      // until-mode poll interval
  cron?: string;            // cron mode: schedule (5-field cron, @daily…, or '@every 30m')
  message?: string;         // cron mode: what to send the agent each time
}
export interface CreateWatchRes { watch: Watch; reattached: boolean }

/** `GET /api/me` (agent token): what `axo status` prints. */
export interface MeRes { agent: Agent; team: Team; project: Project; watches: Watch[]; teammates: WhoEntry[] }

// Cross-server InnerChat (name@server), relayed by the app. Nodes never talk to each other: the
// app reads each node's outbox (node token), posts envelopes to the target node's relay-in and
// acks them on the origin node. Answers travel the same way in the other direction.
export interface RelayEnvelope {
  id: string;
  kind: 'ask' | 'tell' | 'answer';
  from: { agentId: string; name: string; role: string };
  toServer: string;         // server alias as typed by the agent (the app resolves it)
  toAgent: string | null;   // target agent name; null for answers
  replyTo: string | null;   // answers: id of the ask/tell envelope on the origin node
  text: string;
  error: string | null;     // answers: set when the target could not answer (stopped, silent, …)
  createdAt: number;
}
/** POST /api/innerchat/relay-in (node token). fromServer = the app's alias for the origin node. */
export interface RelayInReq { envelope: RelayEnvelope; fromServer: string }
/** A server the app knows, pushed with PUT /api/innerchat/peers (node token). id: unique slug; 'local' = the local node. */
export interface PeerServer { id: string; name: string; connected: boolean }
export interface PeersReq { servers: PeerServer[] }
/** POST /api/innerchat/outbox/:id/ack (node token), after the app tried to deliver it. */
export interface RelayAckReq { ok: boolean; error?: string }

// Merge view: a branch compared with the branch it merges into.
export interface DiffFile { path: string; additions: number; deletions: number; binary: boolean }
export interface BranchDiff {
  base: string;             // merges into this branch
  branch: string;           // the team (or per-agent) branch
  ahead: number;            // commits on branch not on base
  behind: number;           // commits on base not on branch
  commits: { sha: string; subject: string }[];   // newest first, max 100
  files: DiffFile[];
  patch: string;            // unified diff base...branch (merge-base to branch tip)
  truncated: boolean;       // patch was cut at 512KB
  dirty: string[];          // uncommitted changes in the branch's worktree (`git status --porcelain`): not part of the diff
}
export interface MergeReq { strategy?: 'merge' | 'squash' }  // default 'merge'
export interface MergeRes { merged: true; strategy: 'merge' | 'squash'; base: string; branch: string; commit: string }

export type CoordinationEvent =
  | { type: 'knock:denied'; agentId: string; agentName: string; tool: string; path: string; owner: string | null; reason: string }
  | { type: 'innerchat:turn'; thread: ChatThread; turn: ChatTurn }
  | { type: 'watch:upsert'; watch: Watch }
  | { type: 'watch:removed'; watchId: string }
  | { type: 'innerchat:outbox'; envelope: RelayEnvelope }
  | { type: 'team:merged'; teamId: string; agentId: string | null; base: string; branch: string; commit: string; strategy: 'merge' | 'squash' };

// ── Remote nodes / servers (Axo-Remote) ─────────────────────
// Served by every node at GET /api/version. `build` is a content hash of the
// bundle ('dev' from source) — it, not `version`, decides whether a node is stale.

export interface VersionInfo { version: string; build: string; nodeId: string; hostname: string }

/** A server the app manages over SSH. Persisted by the app (servers.json). No secrets:
 *  keys and passphrases stay with ssh-agent / Keychain / ~/.ssh/config. */
export interface ServerConfig {
  id: string;              // also the renderer's nodeKey
  name: string;
  host: string;            // hostname or ~/.ssh/config alias
  user?: string;
  port?: number;
  identityFile?: string;
  remotePort: number;      // node port on the server (default 31500, bound to 127.0.0.1)
  autoConnect: boolean;    // connect on app start
}
export type ServerInput = Omit<ServerConfig, 'id' | 'remotePort' | 'autoConnect'> & Partial<Pick<ServerConfig, 'remotePort' | 'autoConnect'>>;

/** Host block from ~/.ssh/config (wildcard patterns skipped). */
export interface SshHostEntry { alias: string; hostName?: string; user?: string; port?: number; identityFile?: string }

export type CheckStatus = 'pass' | 'warn' | 'fail';
export interface PreflightCheck { id: string; label: string; status: CheckStatus; detail: string }
export interface PreflightResult {
  ok: boolean;             // no 'fail' checks
  ts: number;
  checks: PreflightCheck[];
  nodePath?: string;       // absolute path of node on the server
  nodeFlags: string[];     // e.g. ['--experimental-sqlite'] on node 22.5–22.12
  pathEnv?: string;        // login-shell PATH on the server (given to the node)
  systemd: boolean;        // `systemctl --user` usable
  linger: boolean;
  deployedBuild?: string;
}

export type ServerPhase = 'idle' | 'preflight' | 'deploying' | 'connecting' | 'connected' | 'reconnecting' | 'updating' | 'error';
export interface ServerStatus {
  phase: ServerPhase;
  message?: string;        // progress or last error
  localPort?: number;      // tunnel endpoint on this Mac
  node?: VersionInfo;      // the running node, once reachable
  deployMode?: 'systemd' | 'nohup';
  updateAvailable: boolean;  // node.build !== bundled build
  updateWaiting: boolean;    // update requested, waiting for agents to finish their turns
  preflight?: PreflightResult;
}
export interface ServerView { config: ServerConfig; status: ServerStatus }

export interface LocalNodeStatus { node?: VersionInfo; updateAvailable: boolean; updateWaiting: boolean; message?: string }
export interface ServersSnapshot {
  bundled: { version: string; build: string };
  local: LocalNodeStatus;
  servers: ServerView[];
}

// ── files (Phase 4) ─────────────────────────────────────────
// All routes live under /projects/:id/files/*. Paths are relative to the file root
// and confined to it (no absolute paths, no `..`, symlinks may not escape).
// The root is the project folder, a team's worktree with `?team=<teamId>`, or an agent's
// own worktree (its workdir) with `?agent=<agentId>`.
// Raw/media URLs authenticate with `?token=` because <img>/<video> cannot send headers.

export interface FileEntry {
  name: string;
  path: string;            // relative to the root, '/'-separated
  dir: boolean;
  size?: number;           // files only
  hasChildren?: boolean;   // dirs only
}
/** GET /projects/:id/files/tree?path= */
export interface FileTree { root: string; path: string; entries: FileEntry[] }
/** GET /projects/:id/files/read?path= — content is null for binary or oversized files. */
export interface FileContent { path: string; content: string | null; binary: boolean; size: number; mtime: number; language: string }
/** POST /projects/:id/files/write — 409 if `baseMtime` is given and the file changed since. */
export interface WriteFileReq { path: string; content: string; baseMtime?: number }
export interface WriteFileRes { path: string; size: number; mtime: number }
/** POST /projects/:id/files/create */
export interface CreateFileReq { path: string; dir?: boolean; content?: string }
/** POST /projects/:id/files/rename */
export interface RenameFileReq { from: string; to: string }
/** POST /projects/:id/files/upload — base64 contents, written into `dir`. */
export interface UploadReq { dir?: string; files: { name: string; content: string }[] }
export interface UploadRes { uploaded: { path: string; size: number }[] }
/** GET /projects/:id/files/search?q=&limit= — filename match. */
export interface FileSearchRes { files: { path: string; name: string }[] }
export type GitFileStatus = 'M' | 'A' | 'D' | 'R' | 'U' | '?';
/** GET /projects/:id/files/git-status */
export interface GitStatusRes { isRepo: boolean; branch: string | null; entries: { path: string; status: GitFileStatus }[] }
export interface FileDiff { path: string; status: 'added' | 'modified' | 'deleted'; additions: number; deletions: number; patch: string }
/** GET /projects/:id/files/diff?path= (omit path for the whole working tree) */
export interface DiffRes { diffs: FileDiff[] }
/** POST /projects/:id/files/watch — lease live files:changed for this root (5 min; renew every minute
 *  while viewing). watching=false means the node can't watch here; fall back to polling. */
export interface FileWatchRes { watching: boolean; expiresAt: number; truncated: boolean }
/** GET /projects/:id/files/original?path= — the file at HEAD; null if untracked/new. */
export interface OriginalRes { path: string; content: string | null }

// ── feed polish + usage (Axo-UI) ────────────────────────────

export interface UsageTotals { input: number; output: number; cacheRead: number; cacheCreation: number; costUsd: number; turns: number }
/** GET /usage?since=<ms> — totals since `since` (the UI sends local midnight for "today"). */
export interface UsageSummary { since: number; total: UsageTotals; agents: Record<string, UsageTotals> }


// ── Terminals ────────────────────────────────────────────
// PTY shells on a node (local or remote). Node token only; agent tokens are refused.
// Attach: WS /ws/term/:id?token=… — binary frames are raw PTY bytes both ways; text frames are
// JSON TermClientMsg (from the UI) / TermServerMsg (from the node). On attach the node replays
// the last ~256 KB of output, so a session survives sleep, tunnel drops and reloads.
export interface TerminalInfo {
  id: string;
  cwd: string;
  shell: string;
  pid: number;
  createdAt: number;
  cols: number;
  rows: number;
  exited: boolean;
  exitCode: number | null;
  attached: number;      // live WS attachments
}
/** POST /terminals — cwd defaults to $HOME and must be an existing directory. */
export interface CreateTerminalReq { cwd?: string; cols?: number; rows?: number }
export type TermClientMsg = { type: 'resize'; cols: number; rows: number };
export type TermServerMsg = { type: 'exit'; code: number };

// ── Mobile devices ───────────────────────────────────────
// A phone gets its own token per node (POST /devices, node token only), revocable. Device tokens may only
// read state/events/feeds, message an agent and interrupt it. See docs/MOBILE.md.
export interface Device { id: string; name: string; createdAt: number; lastSeenAt: number | null }
/** POST /devices response. `token` is shown once; `url` is the node's Tailscale address, if it is listening there. */
export interface CreatedDevice extends Device { token: string; url: string | null }
export interface CreateDeviceReq { name: string }
/** GET/PUT /settings/tailscale — the opt-in listener on this node's Tailscale address (100.64.0.0/10). */
export interface TailscaleSettings { enabled: boolean; address: string | null; url: string | null }
/** What the desktop's "Pair phone" QR code encodes. */
export interface PairingPayload { v: 1; nodes: { id: string; name: string; url: string; token: string }[] }
/** POST /agents/:id/attachments — files for a message (phone or desktop). Saved under <workdir>/.axo/uploads/
 *  (kept out of git), names timestamped. Returns absolute paths to put in the message text. */
export interface AttachmentsReq { files: { name: string; content: string }[] } // content: base64
export interface AttachmentsRes { paths: string[] }

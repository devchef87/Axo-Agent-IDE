import type { FeedItem } from '@axo/protocol';
import type { Preview } from './store.ts';

// Pure helpers for the chat: grouping, folding, previews. Mirrors packages/ui (feed.tsx, lib/collapse.ts).

export type ToolItem = Extract<FeedItem, { kind: 'tool' }>;
export type ChatRow =
  | { type: 'item'; id: string; item: FeedItem; continued: boolean; answer?: string }
  | { type: 'draft'; id: string; text: string; continued: boolean; answer?: undefined }
  | { type: 'thinking'; id: string; text: string; live: boolean; continued: boolean; answer?: undefined };

const inAnswer = (r: ChatRow | undefined) =>
  r?.type === 'draft' || r?.type === 'thinking' || (r?.type === 'item' && r.item.kind === 'text');

/**
 * The phone's chat is messages only: tool calls and turn stats (time, cost) are dropped, except a turn that was
 * stopped or failed. Replies and thinking back to back form one answer: `continued` marks the rows after the first,
 * and the answer's last reply carries the whole answer's text in `answer` (for its copy button and sources).
 * All of an answer's thinking (one block per step, between the hidden tool calls) merges into a single row.
 * A streamed draft keeps its item's id, so the same row stays mounted when the final text lands.
 */
export function toChat(items: FeedItem[], drafts: Record<string, { text: string; thinking?: boolean }>): ChatRow[] {
  const out: ChatRow[] = [];
  let thought: Extract<ChatRow, { type: 'thinking' }> | null = null; // this answer's thinking row
  const push = (r: ChatRow) => {
    r.continued = inAnswer(r) && inAnswer(out.at(-1));
    if (!inAnswer(r)) thought = null;
    out.push(r);
  };
  const think = (id: string, text: string, live: boolean) => {
    if (!text.trim()) return;
    if (thought) { thought.text += `\n\n${text}`; thought.live = live; return; }
    thought = { type: 'thinking', id, text, live, continued: false };
    push(thought);
  };
  const ids = new Set<string>();
  for (const item of items) {
    ids.add(item.id);
    if (item.kind === 'tool') continue;
    if (item.kind === 'turn' && !item.interrupted && !item.isError) continue;
    if (item.kind === 'thinking') { think(item.id, item.text, false); continue; }
    push({ type: 'item', id: item.id, item, continued: false });
  }
  for (const [id, d] of Object.entries(drafts)) {
    if (ids.has(id)) continue;
    if (d.thinking) think(id, d.text, true);
    else push({ type: 'draft', id, text: d.text, continued: false });
  }
  // Close each answer: its last finished reply gets the answer's full text.
  let texts: string[] = [];
  let lastReply: ChatRow | null = null;
  out.forEach((r, i) => {
    if (r.type === 'item' && r.item.kind === 'text') { texts.push(r.item.text); lastReply = r; }
    if (!inAnswer(out[i + 1])) {
      if (lastReply && texts.length) (lastReply as Extract<ChatRow, { type: 'item' }>).answer = texts.join('\n\n');
      texts = []; lastReply = null;
    }
  });
  return out;
}

/** Links an answer cites: markdown links and bare URLs, deduped, in order. */
export function linksIn(text: string): string[] {
  const seen = new Set<string>();
  for (const m of text.matchAll(/\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()\]]+[^\s<>()\].,;:!?'"])/g)) seen.add(m[1] ?? m[2]);
  return [...seen];
}

/** Morning / afternoon / evening, for the empty chat. */
export function greeting(hour = new Date().getHours()): string {
  return hour < 5 ? 'Good evening.' : hour < 12 ? 'Good morning.' : hour < 18 ? 'Good afternoon.' : 'Good evening.';
}

/** What the agent is doing right now, in words, from the tool it's running. */
export function activityOf(tool: string | undefined): string {
  switch (tool) {
    case undefined: return 'Thinking';
    case 'Bash': return 'Running a command';
    case 'Read': return 'Reading files';
    case 'Write': case 'Edit': case 'MultiEdit': case 'NotebookEdit': return 'Editing files';
    case 'Glob': case 'Grep': return 'Searching';
    case 'WebFetch': case 'WebSearch': return 'Browsing the web';
    case 'Task': case 'Agent': return 'Delegating';
    case 'TodoWrite': return 'Planning';
    default: return 'Working';
  }
}

export interface Folded { head: string; hiddenLines: number; totalLines: number }

/** Text longer than `maxLines` lines (or `maxChars`) folds to its first `keepLines`. Null when short enough. */
export function foldText(text: string, { maxLines = 14, keepLines = 8, maxChars = 2400 } = {}): Folded | null {
  const lines = text.split('\n');
  if (lines.length <= maxLines && text.length <= maxChars) return null;
  let head = lines.slice(0, keepLines).join('\n');
  if (head.length > maxChars / 2) head = head.slice(0, maxChars / 2) + '…';
  return { head, hiddenLines: Math.max(0, lines.length - keepLines), totalLines: lines.length };
}

export type Sender = 'you' | 'watch' | 'axo' | 'agent';
export function senderOf(author: string): Sender {
  if (author === 'user') return 'you';
  if (author === 'watch' || author === 'schedule') return 'watch';
  if (author === 'axo') return 'axo';
  return 'agent'; // InnerChat: another agent's name
}

/** One line for the drawer: the latest prose or message. */
export function previewOf(item: FeedItem): Preview | null {
  if (item.kind !== 'text' && item.kind !== 'user') return null;
  const text = item.text.replace(/[#*_`>\[\]]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 140);
  if (!text) return null;
  return { text, ts: item.ts, author: item.kind === 'user' ? item.author : undefined };
}

export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** When a message was sent, for the stamp under it. Accepts ms or s timestamps. */
export function sentAgo(ts: number, now = Date.now()): string {
  const t = ts > 1e12 ? ts : ts * 1000;
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  const d = new Date(t);
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (s < 6 * 3600) return `${Math.floor(s / 3600)} h ago`;
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  if (t >= today.getTime()) return `Today ${time}`;
  if (t >= today.getTime() - 86_400_000) return `Yesterday ${time}`;
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time}`;
}

export function timeAgo(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

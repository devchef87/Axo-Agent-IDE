import { memo, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { AlertTriangle, CalendarClock, ChevronDown, ChevronRight, ChevronUp, Eye, Info, OctagonAlert } from 'lucide-react';
import type { Agent, FeedItem } from '@axo/protocol';
import type { FeedState } from '../../stores/store.ts';
import { useTick } from './tool-group.tsx';
import { currentActivity, isChatItem } from '../../lib/activity.ts';
import { parseWatchMessage, type WatchTone } from '../../lib/watch-msg.ts';
import { cn, formatDuration, REFRESH_REASON } from '../ui.tsx';
import { Collapsible } from './collapsible.tsx';
import { FeedContext, useFeedContext } from './feed-context.ts';
import { formatAgo } from '../../lib/agent-form.ts';
import { splitSections } from '../../lib/sections.ts';
import { parseAttachments } from '../../lib/attachments.ts';
import { MessageAttachments } from './attachments.tsx';

type Block =
  | { type: 'item'; item: FeedItem }
  | { type: 'draft'; id: string; text: string };

/** Replies and messages only. Tool calls and reasoning never become lines; the live status line covers them. */
function toBlocks(items: FeedItem[], drafts: Record<string, string>): Block[] {
  const out: Block[] = items.filter(isChatItem).map((item) => ({ type: 'item' as const, item }));
  for (const [id, text] of Object.entries(drafts)) if (!id.startsWith('th-')) out.push({ type: 'draft', id, text });
  return out;
}

export function Feed({ feed, agent, nodeKey, onLoadOlder }: { feed: FeedState; agent: Agent; nodeKey: string; onLoadOlder: () => void }) {
  const scroller = useRef<HTMLDivElement>(null);
  const [stick, setStick] = useState(true);
  const blocks = useMemo(() => toBlocks(feed.items, feed.drafts), [feed.items, feed.drafts]);
  const working = agent.status === 'working' || agent.status === 'starting';
  const lastText = blocks.findLastIndex((b) => b.type === 'item' && b.item.kind === 'text');

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick) el.scrollTop = el.scrollHeight;
  }, [blocks, stick]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 60);
    if (el.scrollTop < 40 && feed.hasMore) onLoadOlder();
  };

  const ctx = useMemo(() => ({ nodeKey, agentId: agent.id, agentName: agent.name, role: agent.role, projectId: agent.projectId, workdir: agent.workdir }), [nodeKey, agent.id, agent.name, agent.role, agent.projectId, agent.workdir]);
  return (
    <FeedContext.Provider value={ctx}>
    <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto">
      <div className="px-6 py-6">
        {feed.hasMore && <div className="mb-3 text-center text-2xs text-faint">Scroll up for earlier messages</div>}
        {!feed.loaded && <div className="py-10 text-center text-xs text-faint">Loading…</div>}
        {feed.loaded && blocks.length === 0 && (
          <div className="py-16 text-center text-[13px] text-faint">
            <div className="mb-1 text-secondary">{agent.name} is ready.</div>
            Send the first instruction below.
          </div>
        )}
        {blocks.map((b, i) => <BlockView key={b.type === 'item' ? b.item.id : b.id} block={b} latest={i === lastText} />)}
        {working && blocks.at(-1)?.type !== 'draft' && <Working agent={agent} feed={feed} />}
      </div>
    </div>
    </FeedContext.Provider>
  );
}

const BlockView = memo(function BlockView({ block, latest }: { block: Block; latest: boolean }) {
  if (block.type === 'draft') return <AgentMessage><div className="md text-[13px]"><Sections text={block.text} /></div></AgentMessage>;
  const item = block.item;
  switch (item.kind) {
    case 'user': return <UserMessage item={item} />;
    case 'text': return <AgentMessage ts={item.ts}><FoldedProse text={item.text} startOpen={latest} /></AgentMessage>;
    case 'system': return <SystemLine item={item} />;
    case 'turn': return <TurnFooter item={item} />;
    case 'rotation': return <RotationDivider item={item} />;
    default: return null;
  }
});

function UserMessage({ item }: { item: Extract<FeedItem, { kind: 'user' }> }) {
  const ctx = useFeedContext();
  const notice = parseWatchMessage(item.text, item.author);
  if (notice) return <WatchLine notice={notice} text={item.text} kind={item.author === 'schedule' ? 'schedule' : 'watch'} />;
  if (item.author === 'user') {
    // Yours: a bubble on the right, so the conversation doesn't read as one wall of text.
    // Attachments show as thumbnails above it (click to view) instead of a list of paths.
    const { text, paths } = ctx ? parseAttachments(item.text) : { text: item.text, paths: [] };
    return (
      <div className="animate-fade-in mb-3 mt-6 flex flex-col items-end gap-1.5 first:mt-0">
        {paths.length > 0 && ctx && (
          <div className="max-w-[min(70%,720px)]">
            <MessageAttachments paths={paths} nodeKey={ctx.nodeKey} projectId={ctx.projectId} agentId={ctx.agentId} workdir={ctx.workdir} />
          </div>
        )}
        {text && (
          <div className="max-w-[min(70%,720px)] whitespace-pre-wrap break-words rounded-[8px] rounded-br-[3px] bg-control px-3.5 py-2 text-[13px] leading-relaxed text-primary">
            <Collapsible as="div" text={text} />
          </div>
        )}
      </div>
    );
  }
  // From another agent: left, with its name and a rule.
  return (
    <div className="animate-fade-in mb-3 mt-6 first:mt-0">
      <div className="label mb-1">{item.author}</div>
      <div className="whitespace-pre-wrap break-words border-l border-border-strong pl-3 text-[13px] leading-relaxed text-secondary">
        <Collapsible as="div" text={item.text} />
      </div>
    </div>
  );
}

const WATCH_TONE: Record<WatchTone, string> = {
  ok: 'text-faint', met: 'text-faint', scheduled: 'text-faint', failed: 'text-danger', timeout: 'text-warning', lost: 'text-warning',
};

/**
 * A watch or schedule waking the agent. The message is for Claude, so the chat shows one quiet line
 * (what fired and how it ended); the full text with the job's output opens on click.
 */
function WatchLine({ notice, text, kind }: { notice: ReturnType<typeof parseWatchMessage> & {}; text: string; kind: 'watch' | 'schedule' }) {
  const [open, setOpen] = useState(false);
  const Icon = kind === 'schedule' ? CalendarClock : Eye;
  return (
    <div className="my-3">
      <button onClick={() => setOpen(!open)} aria-expanded={open}
        className={cn('group flex max-w-full items-center gap-1.5 rounded px-1 -mx-1 text-[11.5px] hover:bg-hover cursor-pointer', WATCH_TONE[notice.tone])}>
        <Icon size={12} className="shrink-0" />
        <span className="shrink-0">{kind === 'schedule' ? 'Scheduled' : 'Watch'}</span>
        <span className="truncate text-muted">{kind === 'schedule' ? notice.label : `"${notice.label}"`}</span>
        {notice.detail && <span className="shrink-0">· {notice.detail}</span>}
        <ChevronRight size={11} className={cn('shrink-0 opacity-0 transition group-hover:opacity-100', open && 'rotate-90 opacity-100')} />
      </button>
      {open && (
        <pre className="mt-1.5 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-[5px] bg-inset px-3 py-2 font-mono text-2xs leading-relaxed text-muted">{text}</pre>
      )}
    </div>
  );
}

const FOLD_OVER = 440;   // px of rendered reply before it folds
const FOLDED_TO = 260;

/**
 * A finished reply. Long ones fold to their first ~260px with a fade and Show more / Show less,
 * measured on the rendered markdown so code blocks and tables aren't cut mid-structure.
 * The latest reply starts open; older long replies start folded.
 */
function FoldedProse({ text, startOpen }: { text: string; startOpen: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState(false);
  const [open, setOpen] = useState(startOpen);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setTall(el.scrollHeight > FOLD_OVER);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const folded = tall && !open;
  const toggle = () => {
    setOpen(!open);
    // Collapsing a long reply from below: keep its top in view instead of jumping past it.
    if (open) requestAnimationFrame(() => ref.current?.scrollIntoView({ block: 'nearest' }));
  };
  return (
    <div className="relative">
      <div ref={ref} style={folded ? { maxHeight: FOLDED_TO, overflow: 'hidden' } : undefined} className="md text-[13px]">
        <Sections text={text} />
      </div>
      {folded && <div className="pointer-events-none absolute inset-x-0 bottom-8 h-16 bg-gradient-to-t from-[var(--bg)] to-transparent" aria-hidden />}
      {tall && (
        <button onClick={toggle} aria-expanded={open}
          className="mt-2 flex h-6 items-center gap-1 rounded-[4px] border border-border px-2 text-2xs text-secondary hover:bg-hover hover:text-primary cursor-pointer">
          {open ? <><ChevronUp size={11} /> Show less</> : <><ChevronDown size={11} /> Show more</>}
        </button>
      )}
    </div>
  );
}

/** An agent reply: name and role above, the text set off by an accent rule (tool calls stay outside it). */
function AgentMessage({ ts, children }: { ts?: number; children: ReactNode }) {
  const ctx = useFeedContext();
  useTick(!!ts, 30_000); // keep "2m ago" current
  return (
    <div className="mb-3 mt-5 first:mt-0">
      {ctx && (
        <div className="mb-1.5 flex items-baseline gap-2">
          <span className="text-[12px] font-medium text-primary">{ctx.agentName}</span>
          {ctx.role && <span className="text-[11px] text-dim">{ctx.role}</span>}
          {ts && ts > 1e12 && <span className="ml-auto text-[10.5px] text-dim" title={new Date(ts).toLocaleString()}>{formatAgo(ts)}</span>}
        </div>
      )}
      {children}
    </div>
  );
}

/** A reply's markdown with one short accent rule per section (split at headings), not one line down the whole reply. */
const Sections = memo(function Sections({ text }: { text: string }) {
  return (
    <>
      {splitSections(text).map((s, i) => (
        <div key={i} className="md-sec border-l border-accent/60 py-1 pl-5 [&+&]:mt-3">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{s}</ReactMarkdown>
        </div>
      ))}
    </>
  );
});

export const Prose = memo(function Prose({ text }: { text: string }) {
  return (
    <div className="md text-[13px]">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>
    </div>
  );
});

/** Context refresh. Deliberately quiet: rotations should feel invisible. */
function RotationDivider({ item }: { item: Extract<FeedItem, { kind: 'rotation' }> }) {
  const why = REFRESH_REASON[item.reason] ?? item.reason;
  const title = [`Context refreshed (${why})`, item.note].filter(Boolean).join('\n\n');
  return (
    <div className="my-5 flex items-center gap-3 text-2xs text-faint" title={title}>
      <span className="h-px flex-1 bg-border-subtle" />
      <span className="cursor-default select-none">context refreshed · gen {item.generation}</span>
      <span className="h-px flex-1 bg-border-subtle" />
    </div>
  );
}

function SystemLine({ item }: { item: Extract<FeedItem, { kind: 'system' }> }) {
  const Icon = item.level === 'error' ? OctagonAlert : item.level === 'warn' ? AlertTriangle : Info;
  return (
    <div
      className={cn(
        'my-2 flex gap-2 border-l px-3 py-1 text-xs',
        item.level === 'error' && 'border-danger text-danger',
        item.level === 'warn' && 'border-warning text-warning',
        item.level === 'info' && 'border-transparent',
        item.level === 'info' && 'text-faint',
      )}
    >
      <Icon size={13} className="mt-0.5 shrink-0" />
      <span className="whitespace-pre-wrap break-words text-xs leading-relaxed">{item.text}</span>
    </div>
  );
}

function TurnFooter({ item }: { item: Extract<FeedItem, { kind: 'turn' }> }) {
  return (
    <div className="mb-4 mt-1.5 flex items-center gap-2 font-mono text-2xs text-faint">
      <span>{formatDuration(item.durationMs)}</span>
      {item.interrupted && <span className="text-warning">· interrupted</span>}
      {item.isError && <span className="text-danger">· ended with error</span>}
    </div>
  );
}

/** The one live line while an agent works: what it's doing right now, and for how long. */
function Working({ agent, feed }: { agent: Agent; feed: FeedState }) {
  useTick(true);
  const { label, detail } = currentActivity(feed.items, feed.drafts, agent.status === 'starting');
  const elapsed = Date.now() - agent.lastActiveAt;
  return (
    <div className="my-3 flex h-6 max-w-[760px] items-center gap-2 text-xs text-faint" role="status" aria-live="polite">
      <span className="flex shrink-0 gap-1">
        {[0, 1, 2].map((i) => (
          <span key={i} className="h-1 w-1 rounded-full bg-working animate-pulse-dot" style={{ animationDelay: `${i * 0.2}s` }} />
        ))}
      </span>
      <span key={label + detail} className="animate-fade-in flex min-w-0 items-center gap-2">
        <span className="shrink-0 text-muted">{label}…</span>
        {detail && <span className="truncate font-mono text-2xs">{detail}</span>}
      </span>
      {/* Right after the activity, not pushed to the far edge where it floats mid-screen. */}
      {elapsed > 3000 && <span className="shrink-0 font-mono text-2xs text-dim">· {formatDuration(Math.round(elapsed / 1000) * 1000)}</span>}
    </div>
  );
}

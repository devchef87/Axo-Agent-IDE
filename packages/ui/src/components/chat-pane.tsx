import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { ArrowUp, GitFork, Loader2, MoreHorizontal, Paperclip, PanelRight, Power, RefreshCw, Square, Trash2, X } from 'lucide-react';
import type { Agent } from '@axo/protocol';
import { feedKey, useAgent, useAxo, useRefreshing, type Selection } from '../stores/store.ts';
import { Feed } from './feed/feed.tsx';
import { cn, IconButton, STATUS_LABEL, StatusDot, useDismiss } from './ui.tsx';
import { relativeToWorkdir, uploadAttachments, withAttachments } from '../lib/attachments.ts';
import { rawUrl } from '../stores/editor.ts';
import { MODELS } from './dialogs.tsx';
import { AttachmentTile, AttachmentViewer, type Viewable } from './feed/attachments.tsx';
import { fileKind, type FileKind } from '../lib/editor-model.ts';

/*
 * One Fleet pane: header (status, model, agent actions), the agent's feed, and the composer.
 * Reads the agent and feed from the `useAxo` store; sends, interrupts and lifecycle actions go
 * straight to that agent's node over REST. Several panes can be open side by side (`multi`).
 */

/**
 * Chat pane for one agent selection. `index` is the pane slot (used by close and ⌘1-3);
 * `focused` marks the pane the drawer and title-bar breadcrumb follow.
 */
export function ChatPane({ sel, index = 0, focused = true, multi = false }: { sel: Selection; index?: number; focused?: boolean; multi?: boolean }) {
  const agent = useAgent(sel);
  const feed = useAxo((s) => s.feeds[feedKey(sel.nodeKey, sel.agentId)]);
  const loadFeed = useAxo((s) => s.loadFeed);
  const nodeName = useAxo((s) => s.nodes[sel.nodeKey]?.name);
  const nodeStatus = useAxo((s) => s.nodes[sel.nodeKey]?.status);
  const project = useAxo((s) => s.nodes[sel.nodeKey]?.projects.find((p) => p.id === agent?.projectId));

  const closePane = useAxo((s) => s.closePane);

  if (!agent) {
    // A server that hasn't connected (yet) isn't the same as a deleted agent.
    const waiting = nodeStatus !== 'online';
    return (
      <Empty text={waiting ? `Waiting for ${nodeName ?? sel.nodeKey} to connect…` : 'This agent no longer exists.'}>
        {multi && <button className="text-xs text-muted underline hover:text-primary cursor-pointer" onClick={() => closePane(index)}>Close pane</button>}
      </Empty>
    );
  }
  return (
    <div className="flex h-full min-w-0 flex-1 flex-col bg-bg">
      <Header agent={agent} sel={sel} subtitle={`${nodeName} / ${project?.name ?? ''}`} index={index} focused={focused} multi={multi} />
      {feed ? (
        <Feed feed={feed} agent={agent} nodeKey={sel.nodeKey} onLoadOlder={() => void loadFeed(sel.nodeKey, sel.agentId, true)} />
      ) : (
        <div className="flex-1" />
      )}
      <Composer agent={agent} sel={sel} autoFocus={focused} />
    </div>
  );
}

/** Pane header: status, name, role, refresh indicator, model, drawer toggle and the actions menu. */
function Header({ agent, sel, subtitle, index, focused, multi }: { agent: Agent; sel: Selection; subtitle: string; index: number; focused: boolean; multi: boolean }) {
  const client = useAxo((s) => s.client);
  const closePane = useAxo((s) => s.closePane);
  const drawerOpen = useAxo((s) => s.ui.drawer);
  const setUi = useAxo((s) => s.setUi);
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const refreshing = useRefreshing(sel);
  useDismiss(menuRef, menu, () => setMenu(false));

  const act = async (fn: () => Promise<unknown>) => { setMenu(false); try { await fn(); } catch (e: any) { alert(e.message); } };

  return (
    <div className={cn('flex h-10 shrink-0 items-center gap-2.5 border-b border-border-subtle pl-4 pr-2',
      multi && focused && 'shadow-[inset_0_1px_0_var(--accent)]')}>
      <StatusDot status={agent.status} />
      <span className={cn('truncate text-[13px] font-medium', multi && !focused ? 'text-secondary' : 'text-primary')} title={subtitle}>{agent.name}</span>
      <span className="hidden shrink-0 font-mono text-2xs text-faint @md:inline">{agent.role}</span>
      {refreshing ? (
        <span className="flex shrink-0 items-center gap-1 font-mono text-2xs text-rotating" title="Preparing a fresh context in the background; the agent keeps working">
          <RefreshCw size={10} className="animate-spin [animation-duration:2s]" /> refreshing
        </span>
      ) : (
        <span className={cn('shrink-0 font-mono text-2xs', agent.status === 'error' ? 'text-danger' : 'text-faint')}>{STATUS_LABEL[agent.status]}</span>
      )}
      <div className="ml-auto flex min-w-0 items-center gap-4">
        <Readouts agent={agent} nodeKey={sel.nodeKey} />
        <div className="flex shrink-0 items-center gap-0.5">
        <IconButton
          title="Agent settings (⌘I)"
          aria-pressed={drawerOpen && focused}
          className={cn(drawerOpen && focused && 'bg-control text-primary')}
          onClick={() => setUi({ drawer: !(drawerOpen && focused) })}
        >
          <PanelRight size={14} />
        </IconButton>
        <div ref={menuRef} className="relative">
          <IconButton title="Agent actions" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}><MoreHorizontal size={14} /></IconButton>
          {menu && (
            <div role="menu" className="absolute right-0 top-7 z-20 w-48 rounded-md border border-border bg-elevated py-1 shadow-pop">
              <MenuItem icon={RefreshCw} disabled={refreshing} onClick={() => { setMenu(false); setUi({ refresh: sel }); }}>Refresh context…</MenuItem>
              <MenuItem icon={GitFork} onClick={() => { setMenu(false); setUi({ fork: sel }); }}>Fork agent…</MenuItem>
              <div className="my-1 border-t border-border-subtle" />
              <MenuItem icon={Power} onClick={() => act(() => client(sel.nodeKey).post(`/agents/${agent.id}/stop`))}>Stop process</MenuItem>
              <MenuItem icon={Trash2} danger onClick={() => {
                if (confirm(`Delete agent ${agent.name}? Its chat history will be removed.`)) void act(() => client(sel.nodeKey).del(`/agents/${agent.id}`));
              }}>Delete agent</MenuItem>
            </div>
          )}
        </div>
        {multi && <IconButton title="Close pane" onClick={() => closePane(index)}><X size={14} /></IconButton>}
        </div>
      </div>
    </div>
  );
}

/**
 * Model label for the pane header. There are deliberately no context or cost readouts: Claude Code
 * manages its own context, and on a subscription there is no per-token cost to watch.
 */
function Readouts({ agent }: { agent: Agent; nodeKey: string }) {
  const label = MODELS.find((m) => m.id === agent.model)?.label.replace(/\s*\(latest\)$/, '') ?? agent.model;
  return <span className="hidden shrink-0 font-mono text-2xs text-faint @2xl:inline" title={agent.model}>{label}</span>;
}

function MenuItem({ icon: Icon, children, onClick, danger, disabled }: { icon: typeof Power; children: string; onClick: () => void; danger?: boolean; disabled?: boolean }) {
  return (
    <button role="menuitem" disabled={disabled} onClick={onClick} className={cn('flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs hover:bg-hover cursor-pointer disabled:opacity-40 disabled:pointer-events-none', danger ? 'text-danger' : 'text-secondary')}>
      <Icon size={13} /> {children}
    </button>
  );
}

const COMPOSER_MIN = 72;      // ~3 lines
const COMPOSER_AUTO_MAX = 280; // auto-grow stops here; dragging can go taller
const HEIGHT_KEY = 'axo.composerHeight'; // manual height, shared by all panes

/** A file being attached: `path` is set once the upload lands on the agent's node, `error` if it failed; `preview` is a local object URL for image thumbnails. */
interface Attachment { id: string; name: string; path: string | null; error?: string; kind: FileKind; preview?: string }

/**
 * Message box. Drafts persist per agent in localStorage. Attachments (picked, pasted or dropped)
 * upload to the agent's node first and are referenced by path in the message text. While the
 * agent is working, sending queues the message for after the current turn; Esc interrupts.
 */
function Composer({ agent, sel, autoFocus }: { agent: Agent; sel: Selection; autoFocus: boolean }) {
  const client = useAxo((s) => s.client);
  const key = `axo.draft.${sel.nodeKey}.${sel.agentId}`;
  const [text, setText] = useState(() => localStorage.getItem(key) ?? '');
  const [error, setError] = useState<string | null>(null);
  const [files, setFiles] = useState<Attachment[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [viewing, setViewing] = useState<Viewable | null>(null);
  // Height set by dragging the top edge; null = grow with the text.
  const [manual, setManual] = useState<number | null>(() => { const v = Number(localStorage.getItem(HEIGHT_KEY)); return v >= COMPOSER_MIN ? v : null; });
  const ta = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const working = agent.status === 'working' || agent.status === 'starting';
  const uploading = files.some((f) => !f.path && !f.error);
  const ready = files.filter((f) => f.path).map((f) => f.path!);

  // Switching agent loads that agent's draft and drops pending attachments.
  // Focus on open only for the focused pane, so opening several panes doesn't fight over focus.
  useEffect(() => { setText(localStorage.getItem(key) ?? ''); setFiles([]); if (autoFocus) ta.current?.focus(); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    if (manual) { el.style.height = manual + 'px'; return; }
    el.style.height = 'auto';
    el.style.height = Math.min(Math.max(el.scrollHeight, COMPOSER_MIN), COMPOSER_AUTO_MAX) + 'px';
  }, [text, manual]);

  // pdf.js fetches its file, and the page's CSP doesn't allow fetching blob: URLs, so PDFs open from the node once uploaded.
  const viewUrl = (f: Attachment): string | undefined => {
    if (f.kind === 'text') return undefined;
    if (f.kind !== 'pdf') return f.preview;
    const rel = f.path ? relativeToWorkdir(agent.workdir, f.path) : null;
    return rel ? rawUrl({ nodeKey: sel.nodeKey, projectId: agent.projectId, team: null, agent: agent.id }, rel) : undefined;
  };
  const remove = (id: string) => setFiles((cur) => cur.filter((x) => { if (x.id === id && x.preview) URL.revokeObjectURL(x.preview); return x.id !== id; }));

  const update = (v: string) => { setText(v); if (v) localStorage.setItem(key, v); else localStorage.removeItem(key); };

  const attach = (list: File[]) => {
    if (!list.length) return;
    const batch: Attachment[] = list.map((f) => {
      const name = f.name || 'pasted image.png';
      const kind = fileKind(name);
      // A local preview straight away, before the upload finishes.
      return { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, name, path: null, kind, preview: kind === 'text' ? undefined : URL.createObjectURL(f) };
    });
    setFiles((cur) => [...cur, ...batch]);
    uploadAttachments(client(sel.nodeKey), agent, list).then(
      (paths) => setFiles((cur) => cur.map((f) => { const i = batch.findIndex((b) => b.id === f.id); return i < 0 ? f : { ...f, path: paths[i] ?? null, error: paths[i] ? undefined : 'upload failed' }; })),
      (e: any) => setFiles((cur) => cur.map((f) => (batch.some((b) => b.id === f.id) ? { ...f, error: e?.message ?? 'upload failed' } : f))),
    );
  };

  const send = async () => {
    const t = text.trim();
    if ((!t && !ready.length) || uploading) return;
    const body = withAttachments(t, ready);
    const kept = files;
    // Clear optimistically; restore text and attachments if the node rejects the message.
    update('');
    setFiles([]);
    setError(null);
    try {
      await client(sel.nodeKey).post(`/agents/${agent.id}/message`, { text: body });
      for (const f of kept) if (f.preview) URL.revokeObjectURL(f.preview);
    } catch (e: any) {
      update(t);
      setFiles(kept);
      setError(e.message);
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
    if (e.key === 'Escape' && working) void client(sel.nodeKey).post(`/agents/${agent.id}/interrupt`);
  };

  // Dragging the top edge grows the box upward (hence startY - clientY), capped at 60% of the window.
  const startResize = (e: ReactPointerEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = ta.current?.offsetHeight ?? COMPOSER_MIN;
    const max = Math.max(COMPOSER_MIN, window.innerHeight * 0.6);
    let h = startH;
    const move = (ev: PointerEvent) => { h = Math.round(Math.min(max, Math.max(COMPOSER_MIN, startH + startY - ev.clientY))); setManual(h); };
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      document.body.style.cursor = '';
      localStorage.setItem(HEIGHT_KEY, String(h));
    };
    document.body.style.cursor = 'row-resize';
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const resetHeight = () => { setManual(null); localStorage.removeItem(HEIGHT_KEY); };

  return (
    <div className="shrink-0 px-6 pb-4 pt-1">
      {error && <div className="mb-1.5 text-xs text-danger">{error}</div>}
      <div
        onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragOver(true); } }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => { if (!e.dataTransfer.files.length) return; e.preventDefault(); setDragOver(false); attach([...e.dataTransfer.files]); }}
        className={cn('relative rounded-[4px] border bg-inset transition-colors', dragOver ? 'border-accent' : 'border-border focus-within:border-control-hover')}
      >
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize message box"
          title="Drag to resize · double-click to fit text"
          tabIndex={-1}
          onPointerDown={startResize}
          onDoubleClick={resetHeight}
          className="absolute inset-x-0 -top-[4px] z-10 h-[8px] cursor-row-resize"
        />
        <textarea
          ref={ta}
          value={text}
          onChange={(e) => update(e.target.value)}
          onKeyDown={onKey}
          onPaste={(e) => { const imgs = [...e.clipboardData.files]; if (imgs.length) { e.preventDefault(); attach(imgs); } }}
          rows={3}
          placeholder={working ? `${agent.name} is working. Queue a follow-up…` : `Message ${agent.name}…`}
          className="block w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-[13px] leading-relaxed text-primary placeholder:text-muted outline-none"
        />
        {files.length > 0 && (
          <div className="flex flex-wrap gap-2 px-3 pb-1.5 pt-1">
            {files.map((f) => (
              <AttachmentTile key={f.id} kind={f.kind} url={f.preview} name={f.name} busy={!f.path && !f.error} error={f.error}
                onOpen={viewUrl(f) ? () => setViewing({ kind: f.kind, url: viewUrl(f)!, name: f.name }) : undefined}
                onRemove={() => remove(f.id)} />
            ))}
          </div>
        )}
        <AttachmentViewer item={viewing} onClose={() => setViewing(null)} />
        <div className="flex items-center gap-2 px-2 pb-2 pt-1">
          <input ref={picker} type="file" multiple hidden onChange={(e) => { attach([...(e.target.files ?? [])]); e.target.value = ''; }} />
          <button
            title="Attach images or files (or paste / drop them here)"
            onClick={() => picker.current?.click()}
            aria-label="Attach files"
            className="flex h-7 w-7 items-center justify-center rounded-full text-muted hover:bg-hover hover:text-primary cursor-pointer"
          >
            <Paperclip size={15} strokeWidth={1.75} />
          </button>
          {agent.queued > 0 && (
            <span className="rounded-[4px] bg-control px-2 py-0.5 text-2xs text-secondary" title="Delivered when the current turn ends">
              {agent.queued} queued
            </span>
          )}
          <div className="ml-auto flex items-center gap-1.5">
            {working && (
              <button
                title="Stop the current turn (Esc)"
                aria-label="Stop"
                onClick={() => void client(sel.nodeKey).post(`/agents/${agent.id}/interrupt`)}
                className="flex h-7 w-7 items-center justify-center rounded-full bg-control text-primary hover:bg-danger/20 hover:text-danger cursor-pointer"
              >
                <Square size={10} fill="currentColor" />
              </button>
            )}
            <button
              title={working ? 'Queue for after this turn (Enter)' : 'Send (Enter) · Shift+Enter for a new line'}
              aria-label={working ? 'Queue' : 'Send'}
              disabled={(!text.trim() && !ready.length) || uploading}
              onClick={() => void send()}
              className="flex h-7 w-7 items-center justify-center rounded-full bg-control text-primary hover:bg-accent/15 hover:text-accent disabled:bg-transparent disabled:text-faint cursor-pointer disabled:cursor-default"
            >
              <ArrowUp size={15} strokeWidth={2.25} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Centered placeholder for a pane with nothing to show; `children` renders below the text. */
export function Empty({ text, children }: { text: string; children?: React.ReactNode }) {
  return (
    <div className="flex h-full flex-1 flex-col items-center justify-center gap-3 bg-bg text-[13px] text-faint">
      <span>{text}</span>
      {children}
    </div>
  );
}

import { useRef, useState, type KeyboardEvent } from 'react';
import { BookOpen, ChevronDown, ChevronRight, Columns2, FolderPlus, Pencil, Plus, RefreshCw, Search, Settings2, Square, Trash2, UsersRound, X } from 'lucide-react';
import type { Agent, Project, Team } from '@axo/protocol';
import { focusedSel, useAxo, useRefreshing, type NodeView } from '../stores/store.ts';
import { sameSel } from '../lib/layout.ts';
import { endAgentDrag, startAgentDrag } from '../lib/dnd.ts';
import { treeNav } from '../lib/tree-nav.ts';
import { cn, ConnDot, ContextMenu, IconButton, StatusDot } from './ui.tsx';
import { groupByTeam } from '../lib/team-groups.ts';
import { ResizeHandle, usePanelWidth } from './resize.tsx';
import { ServersSidebarEntry } from './servers/sidebar-entry.tsx';
import { fuzzyFilter } from '../lib/fuzzy.ts';

/*
 * Left sidebar for the Fleet and Watches views: a server → team → agent tree built from every
 * node in the `useAxo` store, an agent search box, and the Servers entry. Rows open agents
 * (⌘-click for a split), can be dragged into Fleet panes, and carry rename/delete/context menus
 * that call the owning node's REST API.
 */

/** The sidebar; keyboard navigation across the whole tree is handled here via `data-nav` rows. */
export function Sidebar() {
  const nodeOrder = useAxo((s) => s.nodeOrder);
  const nodes = useAxo((s) => s.nodes);
  const list = useRef<HTMLDivElement>(null);
  const size = usePanelWidth('sidebar', 232, 150, 480);
  const [query, setQuery] = useState('');

  // Arrow keys move between rows, Right/Left expand/collapse or go to the parent,
  // Home/End jump, letters jump to the next matching name. Enter opens (⌘Enter: split).
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || !list.current) return;
    const rows = [...list.current.querySelectorAll<HTMLElement>('[data-nav]')];
    const cur = rows.indexOf(document.activeElement as HTMLElement);
    if (cur === -1) return;
    const act = treeNav(rows.map((el) => ({
      level: Number(el.dataset.level),
      expanded: el.hasAttribute('aria-expanded') ? el.getAttribute('aria-expanded') === 'true' : null,
      label: el.dataset.label ?? el.textContent ?? '',
    })), cur, e.key);
    if (!act) return;
    e.preventDefault();
    if ('focus' in act) { rows[act.focus].focus(); rows[act.focus].scrollIntoView({ block: 'nearest' }); }
    else rows[act.toggle].click();
  };

  return (
    <aside style={{ width: size.width }} className="relative flex h-full shrink-0 flex-col border-r border-border-subtle bg-panel">
      <ResizeHandle edge="right" width={size.width} onResize={size.set} onReset={size.reset} label="Resize sidebar" />
      <AgentSearch query={query} setQuery={setQuery} />
      {query.trim() ? <AgentResults query={query.trim()} onDone={() => setQuery('')} /> : (
      <div ref={list} id="axo-sidebar" aria-label="Servers, projects and agents" onKeyDown={onKeyDown} className="flex-1 overflow-y-auto px-1.5 py-1.5">
        {/* A server that's down with nothing cached stays out of the way; the status bar shows its state. */}
        {nodeOrder.filter((k) => nodes[k].status === 'online' || nodes[k].status === 'unauthorized' || nodes[k].projects.length > 0)
          .map((k) => <NodeSection key={k} node={nodes[k]} />)}
      </div>
      )}
      <ServersSidebarEntry />
    </aside>
  );
}

/** Filter box at the top of the sidebar. ↓ moves into the results, Enter opens the first, Esc clears. */
function AgentSearch({ query, setQuery }: { query: string; setQuery: (q: string) => void }) {
  return (
    <div className="shrink-0 px-2 pb-1 pt-2">
      <label className="flex h-7 items-center gap-2 rounded-[5px] bg-inset px-2 text-xs text-faint focus-within:ring-1 focus-within:ring-[var(--ring)]">
        <Search size={12} strokeWidth={1.75} className="shrink-0" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') { setQuery(''); (e.target as HTMLInputElement).blur(); }
            else if (e.key === 'ArrowDown' || e.key === 'Enter') {
              const first = document.querySelector<HTMLElement>('#axo-agent-results [data-result]');
              if (!first) return;
              e.preventDefault();
              if (e.key === 'Enter') first.click(); else first.focus();
            }
          }}
          placeholder="Search agents"
          aria-label="Search agents"
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent text-xs text-primary outline-none placeholder:text-faint"
        />
        {query && <button aria-label="Clear search" onClick={() => setQuery('')} className="shrink-0 hover:text-primary cursor-pointer"><X size={12} /></button>}
      </label>
    </div>
  );
}

/** Matching agents across every server, flat: name, then team and server. Click opens (⌘-click: split). */
function AgentResults({ query, onDone }: { query: string; onDone: () => void }) {
  const nodes = useAxo((s) => s.nodes);
  const order = useAxo((s) => s.nodeOrder);
  const select = useAxo((s) => s.select);
  const openInSplit = useAxo((s) => s.openInSplit);
  const multi = order.length > 1;
  const all = order.flatMap((k) => nodes[k].agents.map((a) => ({
    nodeKey: k, agent: a, team: nodes[k].teams.find((t) => t.id === a.teamId)?.name ?? '', server: nodes[k].name,
  })));
  const hits = fuzzyFilter(all, query, (x) => `${x.agent.name} ${x.agent.role} ${x.team} ${x.server}`);
  const open = (x: (typeof all)[number], split: boolean) => { (split ? openInSplit : select)({ nodeKey: x.nodeKey, agentId: x.agent.id }); onDone(); };
  return (
    <div id="axo-agent-results" role="listbox" aria-label="Matching agents" className="flex-1 overflow-y-auto px-1.5 py-1">
      {hits.length === 0 && <p className="px-2 py-4 text-center text-xs text-faint">No agents match “{query}”.</p>}
      {hits.map((x, i) => (
        <button
          key={`${x.nodeKey}:${x.agent.id}`}
          data-result
          role="option"
          aria-selected={false}
          onClick={(e) => open(x, e.metaKey || e.ctrlKey)}
          onKeyDown={(e) => {
            const rows = [...document.querySelectorAll<HTMLElement>('#axo-agent-results [data-result]')];
            if (e.key === 'ArrowDown') { e.preventDefault(); rows[i + 1]?.focus(); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); (rows[i - 1] ?? document.querySelector<HTMLElement>('input[aria-label="Search agents"]'))?.focus(); }
            else if (e.key === 'Escape') onDone();
          }}
          className="flex min-h-[30px] w-full items-center gap-2 rounded-[5px] px-2 text-left hover:bg-hover focus:bg-hover focus:outline-none cursor-pointer"
        >
          <StatusDot status={x.agent.status} />
          <span className="min-w-0 truncate text-xs text-primary">{x.agent.name}</span>
          <span className="ml-auto min-w-0 shrink truncate text-2xs text-faint">{[x.team, multi ? x.server : null].filter(Boolean).join(' · ')}</span>
        </button>
      ))}
    </div>
  );
}

/** One server (node): header with connection dot and context menu, then its teams and agents. */
function NodeSection({ node }: { node: NodeView }) {
  const [open, setOpen] = useState(false); // servers start collapsed; open the ones you need
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const setUi = useAxo((s) => s.setUi);
  const client = useAxo((s) => s.client);
  const sel = useAxo((s) => focusedSel(s));
  const multiProject = node.projects.length > 1;
  // Server → team → agent. Projects stay out of the tree; with several, each team names its project.
  const groups = node.projects.flatMap((p) => groupByTeam(p.id, node.agents, node.teams).map((g) => ({ ...g, project: p })));
  // New team goes to the project you're working in on this server, else its first project.
  const newTeam = () => {
    const agent = sel?.nodeKey === node.key ? node.agents.find((a) => a.id === sel.agentId) : undefined;
    const projectId = agent?.projectId ?? node.projects[0]?.id;
    if (projectId) setUi({ newTeam: { nodeKey: node.key, projectId } });
  };
  const removeProject = async (p: Project) => {
    if (!confirm(`Remove project "${p.name}" from Axo?\n\nIts teams and agents will be stopped and deleted. Files on disk are not touched.`)) return;
    await client(node.key).del(`/projects/${p.id}`);
  };

  return (
    <div className="mb-3">
      <div className="group flex h-6 items-center gap-1 pl-2 pr-1" onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); }}>
        <button data-nav data-level={1} data-label={node.name} aria-expanded={open}
          className="label !text-[9.5px] !text-dim flex min-w-0 flex-1 items-center gap-2 rounded-sm outline-none hover:!text-secondary focus-visible:bg-hover cursor-pointer"
          onClick={() => setOpen(!open)}
          title={node.projects.map((p) => p.path).join('\n') || node.name}>
          <ConnDot status={node.status} tone={sel?.nodeKey === node.key ? 'active' : 'soft'} />
          <span className="truncate">{node.name}</span>
          {!open && <ChevronRight size={10} />}
        </button>
        <span className="pr-1 font-mono text-[9.5px] text-dim group-hover:hidden group-focus-within:hidden" title={`${node.agents.length} agents`}>{node.agents.length || ''}</span>
        {node.projects.length > 0 && (
          <span className="hidden group-hover:flex group-focus-within:flex">
            <IconButton title="New team" onClick={newTeam}><Plus size={13} /></IconButton>
          </span>
        )}
      </div>
      {menu && (
        <ContextMenu menu={menu} onClose={() => setMenu(null)} items={[
          ...(node.projects.length ? [{ icon: UsersRound, label: 'New team', run: newTeam }] : []),
          { icon: FolderPlus, label: 'Add project', run: () => setUi({ addProject: node.key }) },
          ...node.projects.map((p) => ({ icon: BookOpen, label: multiProject ? `Map & decisions · ${p.name}` : 'Map & decisions', run: () => setUi({ context: { nodeKey: node.key, projectId: p.id } }) })),
          ...node.projects.map((p) => ({ icon: Trash2, label: multiProject ? `Remove ${p.name}` : 'Remove project', danger: true, run: () => void removeProject(p) })),
        ]} />
      )}
      {open && (
        <div>
          {node.status === 'unauthorized' && <p className="px-3 py-1 text-[11px] text-danger">Bad token for this node.</p>}
          {groups.map((g) => (g.team
            ? <TeamSection key={g.team.id} node={node} project={g.project} team={g.team} agents={g.agents} showProject={multiProject} />
            : g.agents.map((a) => <AgentRow key={a.id} nodeKey={node.key} agent={a} />)))}
          {node.status === 'online' && node.projects.length === 0 && (
            <button
              data-nav data-level={2} data-label="Add a project"
              className="flex h-6 w-full items-center gap-1.5 rounded-[5px] px-2 text-[10.5px] text-dim outline-none hover:bg-hover hover:text-secondary focus-visible:bg-hover cursor-pointer"
              onClick={() => setUi({ addProject: node.key })}
            >
              <Plus size={12} /> Add project
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** A team header (collapsible, renamable with double-click or F2) and its agents. */
function TeamSection({ node, project, team, agents, showProject }: { node: NodeView; project: Project; team: Team; agents: Agent[]; showProject: boolean }) {
  const [open, setOpen] = useState(true);
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const setUi = useAxo((s) => s.setUi);
  const client = useAxo((s) => s.client);
  const newAgent = () => setUi({ newAgent: { nodeKey: node.key, projectId: project.id, teamId: team.id } });
  const rename = (name: string) => client(node.key).patch(`/teams/${team.id}`, { name }).then(() => {});
  const working = agents.filter((a) => a.status === 'working' || a.status === 'starting').length;

  return (
    <div>
      <div className="group flex h-[26px] items-center gap-0.5 rounded-[5px] pl-1 pr-1 text-[11px] font-medium text-muted hover:bg-hover"
        onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); }}>
        {editing ? (
          <div className="flex min-w-0 flex-1 items-center gap-1">
            <ChevronDown size={10} className="shrink-0 text-dim" />
            <RenameInput initial={team.name} onSave={rename} onDone={() => setEditing(false)} />
          </div>
        ) : (
          <button data-nav data-level={2} data-label={team.name} aria-expanded={open}
            className="flex min-w-0 flex-1 items-center gap-1 rounded-sm outline-none focus-visible:bg-hover cursor-pointer"
            onClick={() => setOpen(!open)} onDoubleClick={() => setEditing(true)}
            onKeyDown={(e) => { if (e.key === 'F2') { e.preventDefault(); setEditing(true); } }}
            title={`${team.name} · ${project.name}${team.branch ? ` · ${team.branch}` : ''} · double-click to rename`}>
            {open ? <ChevronDown size={10} className="shrink-0 text-dim" /> : <ChevronRight size={10} className="shrink-0 text-dim" />}
            <span className="truncate">{team.name}</span>
            {showProject && <span className="shrink-0 truncate font-normal text-dim">· {project.name}</span>}
          </button>
        )}
        {!editing && (
          <span className="pr-1 font-mono text-[9.5px] text-dim group-hover:hidden group-focus-within:hidden" title={`${agents.length} agents${working ? `, ${working} working` : ''}`}>
            {agents.length || ''}
          </span>
        )}
        {!editing && (
          <span className="hidden group-hover:flex group-focus-within:flex">
            <IconButton title="Rename team (F2)" onClick={() => setEditing(true)}><Pencil size={11} /></IconButton>
            <IconButton title="New agent in this team" onClick={newAgent}><Plus size={13} /></IconButton>
          </span>
        )}
      </div>
      {menu && (
        <ContextMenu menu={menu} onClose={() => setMenu(null)} items={[
          { icon: Plus, label: 'New agent', run: newAgent },
          { icon: Pencil, label: 'Rename team', hint: 'F2', run: () => setEditing(true) },
          { icon: UsersRound, label: 'New team', run: () => setUi({ newTeam: { nodeKey: node.key, projectId: project.id } }) },
          { icon: BookOpen, label: 'Map & decisions', run: () => setUi({ context: { nodeKey: node.key, projectId: project.id } }) },
        ]} />
      )}
      {open && agents.map((a) => <AgentRow key={a.id} nodeKey={node.key} agent={a} />)}
      {open && agents.length === 0 && (
        <button
          data-nav data-level={3} data-label="New agent"
          className="flex h-6 w-full items-center gap-1.5 rounded-[5px] pl-[22px] text-[10.5px] text-dim outline-none hover:bg-hover hover:text-secondary focus-visible:bg-hover cursor-pointer"
          onClick={newAgent}
        >
          <Plus size={12} /> New agent
        </button>
      )}
    </div>
  );
}

/** Inline name editor: Enter saves, Escape cancels, clicking away saves. Errors from the node show under it. */
function RenameInput({ initial, onSave, onDone }: { initial: string; onSave(name: string): Promise<void>; onDone(): void }) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const commit = async () => {
    const name = value.trim();
    if (!name || name === initial) { onDone(); return; }
    setBusy(true);
    try { await onSave(name); onDone(); } catch (e: any) { setError(friendlyNameError(e?.message)); setBusy(false); }
  };
  return (
    <div className="min-w-0 flex-1 py-0.5">
      <input
        autoFocus
        aria-label="New name"
        aria-invalid={!!error}
        value={value}
        readOnly={busy} // not disabled: a disabled input drops focus, and Escape would stop working after an error
        maxLength={40}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => { setValue(e.target.value); setError(null); }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') { e.preventDefault(); void commit(); }
          if (e.key === 'Escape') { e.preventDefault(); onDone(); }
        }}
        onBlur={() => (error ? onDone() : void commit())}
        className={cn('h-5 w-full rounded-[3px] border bg-inset px-1.5 text-[11px] text-primary outline-none', error ? 'border-danger' : 'border-control-hover')}
      />
      {error && <div className="pt-0.5 text-[9.5px] leading-tight text-danger">{error}</div>}
    </div>
  );
}

/** Maps the node's rename validation errors to user-facing copy. */
function friendlyNameError(msg = ''): string {
  if (/taken|already exists/i.test(msg)) return 'That name is already used in this project.';
  if (/invalid name/i.test(msg)) return 'Use up to 40 letters, numbers, . _ or -.';
  return msg || 'Rename failed.';
}

/**
 * One agent: status, name, role, refresh/queued indicators. Draggable into Fleet panes; F2
 * renames, Delete or ⌘Backspace deletes, right-click opens the context menu.
 */
function AgentRow({ nodeKey, agent }: { nodeKey: string; agent: Agent }) {
  const sel = { nodeKey, agentId: agent.id };
  const focused = useAxo((s) => sameSel(focusedSel(s), sel));
  // Open in any pane; only affects styling when the row is not the focused one.
  const visible = useAxo((s) => s.layout.panes.some((p) => sameSel(p, sel)));
  const select = useAxo((s) => s.select);
  const openInSplit = useAxo((s) => s.openInSplit);
  const setUi = useAxo((s) => s.setUi);
  const client = useAxo((s) => s.client);
  const refreshing = useRefreshing(sel);
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const indent = 'pl-[22px]';
  // Has a live claude process, so "Stop process" is meaningful.
  const running = agent.status === 'working' || agent.status === 'starting' || agent.status === 'idle' || agent.status === 'rotating';

  const rename = (name: string) => client(nodeKey).patch(`/agents/${agent.id}`, { name }).then(() => {});
  const remove = async () => {
    if (!confirm(`Delete agent "${agent.name}"?\n\nIts process is stopped, its chat history is deleted and its watches are cancelled. Files on disk are not touched.`)) return;
    try { await client(nodeKey).del(`/agents/${agent.id}`); } catch (e: any) { alert(`Couldn't delete ${agent.name}: ${e.message}`); }
  };

  if (editing) {
    return (
      <div className={cn('flex min-h-[30px] w-full items-center gap-2 rounded-[5px] pr-2', indent)}>
        <StatusDot status={agent.status} />
        <RenameInput initial={agent.name} onSave={rename} onDone={() => setEditing(false)} />
      </div>
    );
  }

  return (
    <>
      <button
        draggable
        onDragStart={(e) => startAgentDrag(e, sel, agent.name)}
        onDragEnd={endAgentDrag}
        onClick={(e) => (e.metaKey || e.ctrlKey ? openInSplit : select)(sel)}
        onDoubleClick={() => setEditing(true)}
        onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); openInSplit(sel); }
          if (e.key === 'F2') { e.preventDefault(); setEditing(true); }
          if ((e.key === 'Delete' || (e.key === 'Backspace' && e.metaKey))) { e.preventDefault(); void remove(); }
        }}
        data-nav data-level={3} data-label={agent.name} data-agent={`${nodeKey}:${agent.id}`}
        title="Click to open · ⌘-click for a split · double-click or F2 to rename · right-click for more"
        aria-current={focused ? 'true' : undefined}
        className={cn(
          'relative flex w-full items-center gap-2 rounded-[5px] py-[5px] pr-2 text-left outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent cursor-pointer', indent,
          // Focused: accent name, no fill. Open in another pane: primary text. Otherwise secondary.
          focused ? 'text-accent-text' : visible ? 'text-primary hover:bg-hover' : 'text-secondary hover:bg-hover hover:text-primary',
        )}
      >
        <StatusDot status={agent.status} />
        <span className="min-w-0">
          <span className="block truncate text-[11px] leading-[15px]">{agent.name}</span>
          <span className="block truncate text-[10.5px] leading-[14px] text-dim">{agent.role || agent.model}</span>
        </span>
        {refreshing && <RefreshCw size={10} className="shrink-0 animate-spin text-rotating [animation-duration:2s]" aria-label="refreshing" />}
        {agent.queued > 0 && <span className="ml-auto font-mono text-[9.5px] text-dim" title={`${agent.queued} queued`}>{agent.queued}</span>}
      </button>
      {menu && (
        <ContextMenu menu={menu} onClose={() => setMenu(null)} items={[
          { icon: Columns2, label: 'Open in split', hint: '⌘-click', run: () => openInSplit(sel) },
          { icon: Pencil, label: 'Rename', hint: 'F2', run: () => setEditing(true) },
          { icon: Settings2, label: 'Agent settings', run: () => { select(sel); setUi({ drawer: true }); } },
          ...(running ? [{ icon: Square, label: 'Stop process', run: () => void client(nodeKey).post(`/agents/${agent.id}/stop`) }] : []),
          { icon: Trash2, label: 'Delete agent', danger: true, hint: '⌦', run: () => void remove() },
        ]} />
      )}
    </>
  );
}

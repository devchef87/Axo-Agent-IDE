import { useEffect, useRef, useState } from 'react';
import { lazy, Suspense } from 'react';
import { Eye, Monitor, SquareTerminal, Moon, Search, Sun } from 'lucide-react';
import { focusedSel, useAxo } from './stores/store.ts';
import { isElectron, isMac } from './lib/bridge.ts';
import { Sidebar } from './components/sidebar.tsx';
import { Fleet } from './components/fleet.tsx';
import { ErrorBoundary } from './components/error-boundary.tsx';
import { AgentDrawer } from './components/agent-drawer.tsx';
import { CommandPalette } from './components/palette.tsx';
import { focusPaneComposer, focusSidebar, modalOpen, openNewAgent, openQuickOpen, toggleDrawer, toggleView } from './lib/actions.ts';
import { AddProjectDialog, ForkDialog, NewAgentDialog, NewTeamDialog, RefreshDialog } from './components/dialogs.tsx';
import { ProjectContextDialog } from './components/project-context.tsx';
import { cn, ConnDot, useDismiss } from './components/ui.tsx';
import { ACCENTS, useTheme, type ThemePref } from './lib/theme.ts';
import { ServersPanel } from './components/servers/servers-panel.tsx';
import { startNotifications } from './lib/notifications.ts';
import { TerminalPanel } from './components/terminal/terminal-panel.tsx';
import { startTerminalSync, useTerminals } from './stores/terminals.ts';
import { WatchesView } from './components/watches/watches-view.tsx';
import { useActiveWatchCount, useWatchSync } from './stores/watches.ts';

/*
 * Root of the renderer. Owns the window chrome (title bar, status bar), switches between the
 * Fleet, Editor and Watches views from `useAxo().view`, mounts the app-wide dialogs, and starts
 * the long-lived background syncs (node connections, notifications, terminals, watches).
 */

/** Top-level layout; mounted once by main.tsx. */
export function App() {
  const init = useAxo((s) => s.init);
  const drawer = useAxo((s) => s.ui.drawer);
  const view = useAxo((s) => s.view);
  useEffect(() => { void init(); }, [init]); // connects to every known node and opens their WS streams
  useEffect(() => { startNotifications(); }, []);
  useEffect(() => startTerminalSync(), []);
  useGlobalShortcuts();
  useWatchSync();

  return (
    <div className="flex h-full flex-col">
      <TitleBar />
      <div className="flex min-h-0 flex-1">
        {/* The editor has its own file tree; the teams sidebar would only take room from the code. */}
        {view !== 'editor' && <Sidebar />}
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1">
            <ErrorBoundary resetKey={view} label={view === 'fleet' ? 'Fleet' : view[0].toUpperCase() + view.slice(1)} onReset={view === 'fleet' ? undefined : () => useAxo.getState().setView('fleet')}>
            {view === 'editor' ? (
              <Suspense fallback={<div className="flex-1 bg-bg" />}><EditorView /></Suspense>
            ) : view === 'watches' ? (
              <WatchesView />
            ) : (
              <>
                <Fleet />
                {drawer && <AgentDrawer />}
              </>
            )}
            </ErrorBoundary>
          </div>
          <ErrorBoundary label="Terminal" onReset={() => useTerminals.getState().setOpen(false)}>
            <TerminalPanel />
          </ErrorBoundary>
        </main>
      </div>
      <StatusBar />
      <NewAgentDialog />
      <NewTeamDialog />
      <AddProjectDialog />
      <RefreshDialog />
      <ForkDialog />
      <ProjectContextDialog />
      <CommandPalette />
      <ServersPanel />
    </div>
  );
}

// The editor (CodeMirror, language data) loads on first use; pdf.js loads only for PDFs.
const EditorView = lazy(() => import('./components/editor/editor-view.tsx').then((m) => ({ default: m.EditorView })));

const VIEWS = [
  { id: 'fleet' as const, label: 'Fleet' },
  { id: 'editor' as const, label: 'Editor' },
  { id: 'watches' as const, label: 'Watches' },
];


/**
 * The one bar at the top: wordmark, views, where you are, and search. On macOS it is also
 * the window's drag region (the only one; Electron swallows clicks over drag regions, even
 * under modals), with the traffic lights centred in the first 84px. Controls opt out with .no-drag.
 */
function TitleBar() {
  const view = useAxo((s) => s.view);
  const setView = useAxo((s) => s.setView);
  const setUi = useAxo((s) => s.setUi);
  const activeWatches = useActiveWatchCount();
  const mac = isElectron && isMac;
  const crumbs = useAxo((s) => {
    const sel = focusedSel(s);
    const node = sel ? s.nodes[sel.nodeKey] : undefined;
    const agent = node?.agents.find((a) => a.id === sel!.agentId);
    if (!node || !agent) return null;
    return [node.name, node.projects.find((p) => p.id === agent.projectId)?.name, agent.name].filter(Boolean).join(' / ');
  });
  return (
    <header className={cn('relative flex h-[44px] shrink-0 select-none items-center gap-4 border-b border-border bg-panel pr-3', mac ? 'drag pl-[88px]' : 'pl-4')}>
      {/* Logo and view tabs share one baseline (same size, no boxes), so they read as one row. Nudged 1.5px down
          so the text's optical centre lands on the traffic lights' centre (measured from a retina screenshot). */}
      <div className="flex translate-y-[1.5px] items-baseline gap-4">
      <span className="text-[12.5px] font-semibold leading-none tracking-[-0.01em] text-primary">Axo</span>
      <nav role="tablist" aria-label="View" className="no-drag flex items-baseline gap-3.5">
        {VIEWS.map(({ id, label }) => (
          <button
            key={id}
            role="tab"
            aria-selected={view === id}
            title={id === 'fleet' || id === 'editor' ? `${label} · ⌘E switches Fleet/Editor` : label}
            onClick={() => setView(id)}
            className={cn('flex items-baseline gap-1.5 py-1.5 text-[11.5px] leading-none cursor-pointer transition-colors',
              view === id ? 'text-accent-text' : 'text-muted hover:text-primary')}
          >
            {label}
            {id === 'watches' && activeWatches > 0 && <span className="font-mono text-2xs text-secondary">{activeWatches}</span>}
          </button>
        ))}
      </nav>
      </div>
      <span className="min-w-0 flex-1 truncate text-center font-mono text-xs text-muted">{crumbs}</span>
      <button
        onClick={() => setUi({ palette: true })}
        title="Search agents, projects and commands"
        className="no-drag flex h-[26px] w-60 shrink items-center gap-2 rounded-[5px] bg-inset px-2.5 text-xs text-muted hover:bg-hover hover:text-primary cursor-pointer"
      >
        <Search size={12} strokeWidth={1.75} /> Search or jump to…
        <span className="ml-auto font-mono text-2xs">⌘K</span>
      </button>
    </header>
  );
}

/**
 * App-wide keyboard shortcuts on window keydown. ⌘K always toggles the palette (unless a
 * different modal is open); everything else is suppressed while any modal is open.
 * ⌃` is checked first so it works even with focus inside a terminal.
 */
function useGlobalShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key === '`') { e.preventDefault(); useTerminals.getState().toggle(); return; }
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.isComposing) return;
      // Control keys belong to the shell (⌃C, ⌃L, ⌃E…) while a terminal has focus.
      if (!e.metaKey && (e.target as Element | null)?.closest?.('.xterm')) return;
      const k = e.key.toLowerCase();
      if (k === 'k' && !e.shiftKey) {
        const s = useAxo.getState();
        if (!s.ui.palette && modalOpen()) return;
        e.preventDefault();
        s.setUi({ palette: !s.ui.palette });
        return;
      }
      if (modalOpen()) return;
      if (k === 'n' && !e.shiftKey) { e.preventDefault(); openNewAgent(); }
      else if (k === 'e' && !e.shiftKey) { e.preventDefault(); toggleView(); }
      else if (k === 'l' && !e.shiftKey) { e.preventDefault(); focusSidebar(); } // ⌘0 is the menu's reset-zoom
      else if (k === 'j' && !e.shiftKey) { e.preventDefault(); useTerminals.getState().toggle(); }
      else if (k === 'p' && !e.shiftKey) { e.preventDefault(); openQuickOpen(); }
      else if (k === 'i' && !e.shiftKey) { e.preventDefault(); useAxo.getState().setView('fleet'); toggleDrawer(); }
      else if (/^[1-3]$/.test(k)) { e.preventDefault(); useAxo.getState().setView('fleet'); focusPaneComposer(Number(k) - 1); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}


const THEME_OPTIONS: { pref: ThemePref; label: string; icon: typeof Sun }[] = [
  { pref: 'system', label: 'System', icon: Monitor },
  { pref: 'light', label: 'Light', icon: Sun },
  { pref: 'dark', label: 'Dark', icon: Moon },
];

/** System / light / dark segmented control in the status bar. */
function ThemeToggle() {
  const pref = useTheme((s) => s.pref);
  const theme = useTheme((s) => s.theme);
  const setPref = useTheme((s) => s.setPref);
  return (
    <div role="radiogroup" aria-label="Theme" className="flex items-center rounded border border-border-subtle">
      {THEME_OPTIONS.map(({ pref: p, label, icon: Icon }) => (
        <button
          key={p}
          role="radio"
          aria-checked={pref === p}
          title={p === 'system' ? `${label} theme (currently ${theme})` : `${label} theme`}
          onClick={() => setPref(p)}
          className={cn('flex h-4 w-5 items-center justify-center cursor-pointer transition-colors',
            pref === p ? 'bg-control text-primary' : 'text-faint hover:text-secondary')}
        >
          <Icon size={10} />
        </button>
      ))}
    </div>
  );
}

/** Accent colour: a dot showing the current one; click for the swatches. */
function AccentPicker() {
  const accent = useTheme((s) => s.accent);
  const setAccent = useTheme((s) => s.setAccent);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  const current = ACCENTS.find((a) => a.id === accent) ?? ACCENTS[0];
  return (
    <div ref={ref} className="relative flex items-center">
      <button title={`Accent colour: ${current.label}`} aria-haspopup="true" aria-expanded={open} onClick={() => setOpen(!open)}
        className="flex h-4 w-5 items-center justify-center rounded hover:bg-hover cursor-pointer">
        <span className="h-2.5 w-2.5 rounded-full ring-1 ring-border-strong" style={{ background: 'var(--accent)' }} />
      </button>
      {open && (
        <div role="radiogroup" aria-label="Accent colour"
          className="absolute bottom-7 right-0 z-50 flex gap-3 rounded-[8px] border border-border bg-elevated px-3 py-2.5 shadow-[var(--shadow)]">
          {ACCENTS.map((a) => (
            <button key={a.id} role="radio" aria-checked={accent === a.id} title={a.label}
              onClick={() => { setAccent(a.id); setOpen(false); }}
              className={cn('h-5 w-5 shrink-0 rounded-full cursor-pointer transition-transform hover:scale-110',
                accent === a.id ? 'outline outline-2 outline-offset-2 outline-[var(--text-primary)]' : 'ring-1 ring-inset ring-black/20')}
              style={{ background: a.swatch }} />
          ))}
        </div>
      )}
    </div>
  );
}

/** Connection dot and name for one node; the tooltip carries the error or status and version. */
function NodeStatus({ nodeKey }: { nodeKey: string }) {
  const node = useAxo((s) => s.nodes[nodeKey]);
  return (
    <span className="flex shrink-0 items-center gap-1.5"
      title={[node.error ?? node.status, node.version ? `v${node.version}` : null].filter(Boolean).join(' · ')}>
      <ConnDot status={node.status} tone="soft" /> <span className="text-[9.5px] text-dim">{node.name}</span>
    </span>
  );
}

/** Status-bar button that shows/hides the terminal panel, with a count of live (not exited) tabs. */
function TerminalToggle({ className }: { className: string }) {
  const open = useTerminals((s) => s.open);
  const count = useTerminals((s) => s.tabs.filter((t) => !t.exited).length);
  return (
    <button className={cn(className, 'hover:bg-hover hover:text-secondary cursor-pointer', open && 'text-secondary')}
      title={`${open ? 'Hide' : 'Show'} terminal (⌃\` or ⌘J)`} aria-pressed={open} onClick={() => useTerminals.getState().toggle()}>
      <SquareTerminal size={10} /> terminal{count > 0 && <span className="text-secondary">{count}</span>}
    </button>
  );
}

/** Bottom bar: per-node connection status, working-agent count across all nodes, watches, terminal and theme. */
function StatusBar() {
  const nodes = useAxo((s) => s.nodes);
  const order = useAxo((s) => s.nodeOrder);
  const all = order.flatMap((k) => nodes[k].agents);
  const working = all.filter((a) => a.status === 'working' || a.status === 'starting').length;
  const setView = useAxo((s) => s.setView);
  const activeWatches = useActiveWatchCount();
  const seg = 'flex h-full items-center gap-1.5 border-l border-border-subtle px-3';
  return (
    <footer className="flex h-6 shrink-0 items-stretch border-t border-border-subtle bg-panel font-mono text-2xs text-faint">
      <div className="flex min-w-0 items-center gap-3 px-3">
        {order.map((k) => <NodeStatus key={k} nodeKey={k} />)}
      </div>
      <div className="ml-auto flex items-stretch">
        <span className={seg} title={`${working} working of ${all.length} agents`}>
          {working > 0 && <span className="h-1.5 w-1.5 rounded-full bg-working animate-pulse-dot" aria-hidden />}
          <span className="text-secondary">{working}</span>/{all.length} working
        </span>
        {activeWatches > 0 && (
          <button className={cn(seg, 'hover:bg-hover hover:text-secondary cursor-pointer')} title="Open Watches" onClick={() => setView('watches')}>
            <Eye size={10} /> <span className="text-secondary">{activeWatches}</span> watch{activeWatches === 1 ? '' : 'es'}
          </button>
        )}
        <TerminalToggle className={seg} />
        <span className={cn(seg, 'gap-2 pr-2')}><AccentPicker /><ThemeToggle /></span>
      </div>
    </footer>
  );
}

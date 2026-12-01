import { useRef, useState } from 'react';
import { Download, FileText, FileVideo, Loader2, Music, PanelTop, X } from 'lucide-react';
import { fileKind, type FileKind } from '../../lib/editor-model.ts';
import { displayName, relativeToWorkdir } from '../../lib/attachments.ts';
import { rawUrl, useEditor } from '../../stores/editor.ts';
import { useAxo } from '../../stores/store.ts';
import { MediaViewer } from '../editor/media-viewer.tsx';
import { cn, IconButton, useModalFocus } from '../ui.tsx';

// Attachment chips and thumbnails in the composer and in sent messages, plus the full-size viewer they
// open. Files are served by the agent's node (rawUrl); images and video preview inline, others as cards.

/** What the viewer shows: a URL the browser can load, and how to open it in the editor if it has a project path. */
export interface Viewable { kind: FileKind; url: string; name: string; download?: string; openInEditor?: () => void }

const TILE = 'h-16 w-16';

/** One attachment: a thumbnail for images and video, a labelled card for everything else. */
export function AttachmentTile({ kind, url, name, busy, error, onOpen, onRemove }: {
  kind: FileKind; url?: string; name: string; busy?: boolean; error?: string; onOpen?: () => void; onRemove?: () => void;
}) {
  const [broken, setBroken] = useState(false);
  const thumb = url && !broken && (kind === 'image' || kind === 'video');
  const Icon = kind === 'video' ? FileVideo : kind === 'audio' ? Music : FileText;
  const ext = name.includes('.') ? name.split('.').pop()!.toUpperCase().slice(0, 4) : 'FILE';
  return (
    <div className={cn('group relative shrink-0', thumb ? TILE : 'h-16 w-40')} title={error ?? name}>
      <button
        type="button"
        onClick={onOpen}
        disabled={!onOpen}
        aria-label={`Open ${name}`}
        className={cn(
          'flex h-full w-full overflow-hidden rounded-[6px] border bg-control text-left',
          error ? 'border-danger/60' : 'border-border-subtle hover:border-control-hover',
          onOpen ? 'cursor-pointer' : 'cursor-default',
        )}
      >
        {thumb && kind === 'image' && <img src={url} alt={name} onError={() => setBroken(true)} className="h-full w-full object-cover" draggable={false} />}
        {thumb && kind === 'video' && (
          <>
            {/* #t= makes the browser paint a frame instead of black */}
            <video src={`${url}#t=0.1`} preload="metadata" muted playsInline onError={() => setBroken(true)} className="h-full w-full object-cover" />
            <span className="absolute bottom-1 left-1 rounded-[3px] bg-black/60 px-1 text-[9px] font-medium text-white">VIDEO</span>
          </>
        )}
        {!thumb && (
          <span className="flex min-w-0 flex-1 items-center gap-2.5 px-2.5">
            <span className="flex h-9 w-9 shrink-0 flex-col items-center justify-center rounded-[4px] bg-hover text-muted">
              <Icon size={14} strokeWidth={1.75} />
              <span className="mt-0.5 text-[8px] font-semibold tracking-wide">{ext}</span>
            </span>
            <span className={cn('min-w-0 break-all text-[11px] leading-tight line-clamp-3', error ? 'text-danger' : 'text-secondary')}>{error ?? name}</span>
          </span>
        )}
        {busy && <span className="absolute inset-0 flex items-center justify-center bg-black/35"><Loader2 size={14} className="animate-spin text-white" /></span>}
      </button>
      {onRemove && (
        <button
          type="button"
          title="Remove"
          aria-label={`Remove ${name}`}
          onClick={onRemove}
          className="absolute -right-1.5 -top-1.5 hidden h-[18px] w-[18px] items-center justify-center rounded-full border border-border bg-elevated text-muted shadow-pop hover:text-primary group-hover:flex cursor-pointer"
        >
          <X size={10} />
        </button>
      )}
    </div>
  );
}

/** Full-window viewer for an attachment (images, video, audio, PDF); other files offer the editor or a download. */
export function AttachmentViewer({ item, onClose }: { item: Viewable | null; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useModalFocus(ref, !!item, onClose);
  if (!item) return null;
  return (
    <div className="no-drag fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay)] p-8" onMouseDown={onClose}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={item.name}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
        className="animate-fade-in flex h-full max-h-[90vh] w-full max-w-[1200px] flex-col overflow-hidden rounded-md border border-border bg-elevated shadow-pop outline-none"
      >
        <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border-subtle pl-4 pr-2">
          <span className="min-w-0 flex-1 truncate text-xs text-secondary">{item.name}</span>
          {item.openInEditor && <IconButton title="Open in editor" onClick={() => { item.openInEditor!(); onClose(); }}><PanelTop size={13} /></IconButton>}
          {item.download && <a href={item.download} download={item.name} title="Download" className="flex h-7 w-7 items-center justify-center rounded text-muted hover:bg-hover hover:text-primary"><Download size={13} /></a>}
          <IconButton title="Close (Esc)" onClick={onClose}><X size={14} /></IconButton>
        </div>
        <div className="min-h-0 flex-1">
          {item.kind === 'text'
            ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 text-xs text-faint">
                <FileText size={28} strokeWidth={1.25} />
                <span>No preview for this file type.</span>
                {item.openInEditor && <button className="text-accent hover:underline cursor-pointer" onClick={() => { item.openInEditor!(); onClose(); }}>Open in editor</button>}
              </div>
            )
            : <MediaViewer kind={item.kind} url={item.url} name={item.name} />}
        </div>
      </div>
    </div>
  );
}

/** The files attached to a sent message, served from the agent's folder on its node. */
export function MessageAttachments({ paths, nodeKey, projectId, agentId, workdir }: {
  paths: string[]; nodeKey: string; projectId: string; agentId: string; workdir: string;
}) {
  const [open, setOpen] = useState<Viewable | null>(null);
  const target = { nodeKey, projectId, team: null, agent: agentId };
  return (
    <>
      <div className="flex flex-wrap justify-end gap-1.5">
        {paths.map((p) => {
          const rel = relativeToWorkdir(workdir, p);
          const name = displayName(p);
          const kind = fileKind(p);
          const url = rel ? rawUrl(target, rel) : '';
          const view: Viewable | null = rel ? {
            kind, url, name, download: `${url}&download=1`,
            openInEditor: () => { useEditor.getState().setTarget(target); useEditor.getState().open({ kind: 'file', path: rel }); useAxo.getState().setView('editor'); },
          } : null;
          return <AttachmentTile key={p} kind={kind} url={url || undefined} name={name} onOpen={view ? () => setOpen(view) : undefined} />;
        })}
      </div>
      <AttachmentViewer item={open} onClose={() => setOpen(null)} />
    </>
  );
}

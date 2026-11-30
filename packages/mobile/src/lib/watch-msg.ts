/** Copy of packages/ui/src/lib/watch-msg.ts (mobile is outside the workspaces).
 *
 * Watch and schedule wake-ups are messages *to the agent* (core/watches.ts compose()). In the chat they
 * show as one quiet line; the full text, with the job's output, opens on click.
 */
export type WatchTone = 'ok' | 'failed' | 'timeout' | 'lost' | 'met' | 'scheduled';
export interface WatchNotice { label: string; tone: WatchTone; detail: string }

export function parseWatchMessage(text: string, author: string): WatchNotice | null {
  if (author === 'schedule') {
    const m = /^\[Scheduled message \(([^)]*)\), run (\d+)/.exec(text);
    const body = text.split('\n').slice(2).join(' ').trim();
    return { label: body.length > 80 ? `${body.slice(0, 79)}…` : body || 'Scheduled message', tone: 'scheduled', detail: m ? `${m[1]} · run ${m[2]}` : '' };
  }
  if (author !== 'watch') return null;
  const label = /^\[Watch \S+ fired: "(.*)"\]/.exec(text)?.[1] ?? 'Watch';
  const exit = /Finished with exit code (-?\d+)\./.exec(text);
  if (exit) {
    const code = Number(exit[1]);
    return { label, tone: code === 0 ? 'ok' : 'failed', detail: `exit ${code}` };
  }
  if (/time limit without finishing/.test(text)) return { label, tone: 'timeout', detail: 'timed out' };
  if (/stopped running without recording an exit code/.test(text)) return { label, tone: 'lost', detail: 'lost while the node was down' };
  if (/watch condition is now true/.test(text)) return { label, tone: 'met', detail: 'condition met' };
  return { label, tone: 'ok', detail: '' };
}

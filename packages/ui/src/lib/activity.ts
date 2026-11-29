import type { FeedItem } from '@axo/protocol';

/**
 * The chat shows replies only. While an agent works, one live line says what it's doing right now:
 * the tool it's running ("Running  npm test"), or "Thinking" while it reasons, else "Working".
 */
const DOING: Record<string, string> = {
  Bash: 'Running', Read: 'Reading', Write: 'Writing', Edit: 'Editing', MultiEdit: 'Editing', NotebookEdit: 'Editing',
  Glob: 'Searching', Grep: 'Searching', WebFetch: 'Fetching', WebSearch: 'Searching the web', TodoWrite: 'Planning',
  Task: 'Delegating', Agent: 'Delegating',
};

export interface Activity { label: string; detail: string }

export function currentActivity(items: FeedItem[], drafts: Record<string, string>, starting = false): Activity {
  if (starting) return { label: 'Starting', detail: '' };
  // Only this turn counts: stop at the message that started it.
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === 'user' || it.kind === 'turn') break;
    if (it.kind === 'tool' && it.status === 'running') return { label: DOING[it.tool] ?? it.tool, detail: it.summary ?? '' };
  }
  if (Object.keys(drafts).some((id) => id.startsWith('th-'))) return { label: 'Thinking', detail: '' };
  return { label: 'Working', detail: '' };
}

/** Feed items the chat renders: everything except tool calls and finished reasoning. */
export const isChatItem = (it: FeedItem) => it.kind !== 'tool' && it.kind !== 'thinking';

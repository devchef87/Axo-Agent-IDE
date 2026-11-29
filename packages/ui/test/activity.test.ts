import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FeedItem } from '@axo/protocol';
import { currentActivity, isChatItem } from '../src/lib/activity.ts';

const it = (x: Partial<FeedItem> & { kind: FeedItem['kind'] }, n = 0) => ({ id: `i${n}`, ts: n, ...x }) as FeedItem;

test('the live line names the running tool, in the present tense', () => {
  const items = [
    it({ kind: 'user', text: 'go', author: 'user' } as any, 1),
    it({ kind: 'tool', tool: 'Read', summary: 'src/a.ts', status: 'ok' } as any, 2),
    it({ kind: 'tool', tool: 'Bash', summary: 'npm test', status: 'running' } as any, 3),
  ];
  assert.deepEqual(currentActivity(items, {}), { label: 'Running', detail: 'npm test' });
});

test('thinking, starting, and plain working; a running tool from an earlier turn does not count', () => {
  const old = [it({ kind: 'tool', tool: 'Bash', summary: 'x', status: 'running' } as any, 1), it({ kind: 'user', text: 'next', author: 'user' } as any, 2)];
  assert.equal(currentActivity(old, {}).label, 'Working');
  assert.equal(currentActivity(old, { 'th-1': '…' }).label, 'Thinking');
  assert.equal(currentActivity(old, {}, true).label, 'Starting');
  assert.equal(currentActivity([it({ kind: 'tool', tool: 'Mystery', summary: 's', status: 'running' } as any)], {}).label, 'Mystery');
});

test('only replies and messages reach the chat', () => {
  const kinds = ['user', 'text', 'tool', 'thinking', 'system', 'turn', 'rotation'] as const;
  assert.deepEqual(kinds.filter((k) => isChatItem(it({ kind: k } as any))), ['user', 'text', 'system', 'turn', 'rotation']);
});

// Pure-logic tests: `npm test` (node:test with native type stripping; no React Native needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FeedItem } from '@axo/protocol';

(globalThis as any).__DEV__ = false;
const { isAllowedUrl, parsePairing } = await import('../src/lib/pairing.ts');
const { activityOf, foldText, greeting, linksIn, previewOf, senderOf, sentAgo, toChat } = await import('../src/lib/feed.ts');

test('only Tailscale addresses are allowed over http', () => {
  assert.ok(isAllowedUrl('http://100.101.102.103:31500'));
  assert.ok(isAllowedUrl('http://100.64.0.1:31500'));
  assert.ok(isAllowedUrl('http://100.127.255.255:31500'));
  assert.ok(isAllowedUrl('http://spark.tail1234.ts.net:31500'));
  assert.ok(isAllowedUrl('https://example.com'));
  assert.ok(!isAllowedUrl('http://100.128.0.1:31500'));
  assert.ok(!isAllowedUrl('http://100.63.0.1:31500'));
  assert.ok(!isAllowedUrl('http://192.168.1.10:31500'));
  assert.ok(!isAllowedUrl('http://localhost:31500')); // dev builds only
  assert.ok(!isAllowedUrl('ftp://100.101.102.103'));
  assert.ok(!isAllowedUrl('nonsense'));
});

test('parsePairing reads the QR payload and trims trailing slashes', () => {
  const nodes = parsePairing(JSON.stringify({ v: 1, nodes: [
    { id: 'axom-spark', name: 'Axom Spark', url: 'http://100.101.102.103:31500/', token: 't1' },
    { id: 'box', url: 'http://box.tail1.ts.net:31500', token: 't2' },
    { id: 'bad-entry' },
  ] }));
  assert.deepEqual(nodes, [
    { id: 'axom-spark', name: 'Axom Spark', url: 'http://100.101.102.103:31500', token: 't1' },
    { id: 'box', name: 'box', url: 'http://box.tail1.ts.net:31500', token: 't2' },
  ]);
});

test('parsePairing rejects junk, wrong versions, empty lists and non-Tailscale URLs', () => {
  assert.throws(() => parsePairing('hello'), /isn't an Axo pairing code/);
  assert.throws(() => parsePairing('{"v":2,"nodes":[]}'), /isn't an Axo pairing code/);
  assert.throws(() => parsePairing('{"v":1,"nodes":[]}'), /no servers/);
  assert.throws(() => parsePairing('{"v":1,"nodes":[{"id":"x","name":"X","url":"http://10.0.0.5:31500","token":"t"}]}'), /X: .* not a Tailscale address/);
});

const base = { ts: 1 };
const tool = (id: string, status: 'running' | 'ok' | 'error' = 'ok'): FeedItem => ({ ...base, id, kind: 'tool', tool: 'Bash', summary: 'ls', input: {}, status });

test('toChat keeps messages only, shares headers between back-to-back replies, keys drafts by item id', () => {
  const turn = (id: string, extra = {}): FeedItem => ({ ...base, id, kind: 'turn', durationMs: 1000, costUsd: 0.5, interrupted: false, isError: false, ...extra } as FeedItem);
  const items: FeedItem[] = [
    { ...base, id: 'u1', kind: 'user', text: 'go', author: 'user' },
    tool('t1'), { ...base, id: 'x1', kind: 'text', text: 'checking' },
    tool('t2'), { ...base, id: 'x2', kind: 'text', text: 'done' },
    turn('r1'),
    { ...base, id: 'u2', kind: 'user', text: 'again', author: 'user' },
    turn('r2', { interrupted: true }),
    tool('t3', 'running'),
  ];
  const rows = toChat(items, { 'th-0': { text: 'hmm', thinking: true }, 'm-0': { text: 'stream' }, x2: { text: 'stale draft' } });
  assert.deepEqual(rows.map((r) => r.id), ['u1', 'x1', 'x2', 'u2', 'r2', 'th-0', 'm-0']);
  assert.deepEqual(rows.map((r) => r.continued), [false, false, true, false, false, false, true]);
  assert.deepEqual(rows.map((r) => r.answer), [undefined, undefined, 'checking\n\ndone', undefined, undefined, undefined, undefined]);
  assert.equal(rows[5].type === 'thinking' && rows[5].live, true);
});

test('toChat merges an answer\'s thinking steps into one row', () => {
  const th = (id: string, text: string): FeedItem => ({ ...base, id, kind: 'thinking', text } as FeedItem);
  const items: FeedItem[] = [
    { ...base, id: 'u1', kind: 'user', text: 'go', author: 'user' },
    th('a', 'one'), tool('t1'), th('b', 'two'), tool('t2'), th('c', 'three'),
    { ...base, id: 'x1', kind: 'text', text: 'done' },
    { ...base, id: 'u2', kind: 'user', text: 'more', author: 'user' },
    th('d', 'four'),
  ];
  const rows = toChat(items, {});
  assert.deepEqual(rows.map((r) => r.id), ['u1', 'a', 'x1', 'u2', 'd']);
  assert.equal(rows[1].type === 'thinking' && rows[1].text, 'one\n\ntwo\n\nthree');
});

test('linksIn finds markdown and bare links once each', () => {
  assert.deepEqual(linksIn('See [docs](https://a.com/x) and https://b.org/y. Again https://a.com/x'), ['https://a.com/x', 'https://b.org/y']);
  assert.deepEqual(linksIn('no links'), []);
});

test('greeting follows the time of day', () => {
  assert.equal(greeting(8), 'Good morning.');
  assert.equal(greeting(14), 'Good afternoon.');
  assert.equal(greeting(21), 'Good evening.');
});

test('activityOf names the running tool in words', () => {
  assert.equal(activityOf(undefined), 'Thinking');
  assert.equal(activityOf('Bash'), 'Running a command');
  assert.equal(activityOf('mcp__x__y'), 'Working');
});

test('foldText folds long text only', () => {
  assert.equal(foldText('a\nb'), null);
  const long = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n');
  const f = foldText(long)!;
  assert.equal(f.totalLines, 30);
  assert.equal(f.head.split('\n').length, 8);
});

test('senderOf and previewOf', () => {
  assert.equal(senderOf('user'), 'you');
  assert.equal(senderOf('watch'), 'watch');
  assert.equal(senderOf('axo'), 'axo');
  assert.equal(senderOf('Axo-Manager'), 'agent');
  assert.deepEqual(previewOf({ ts: 5, id: 'a', kind: 'text', text: '## Done\n\n**All** tests `pass`' }), { text: 'Done All tests pass', ts: 5, author: undefined });
  assert.equal(previewOf(tool('t')), null);
  assert.equal(previewOf({ ts: 1, id: 'u', kind: 'user', text: 'hi', author: 'user' })?.author, 'user');
});

const { withAttachments, nameFor, formatBytes } = await import('../src/lib/attachments.ts');

test('attachments: message text matches the desktop format', () => {
  assert.equal(withAttachments('look', []), 'look');
  assert.equal(withAttachments('look', ['/w/.axo/uploads/a.png']), 'look\n\nAttached file:\n- /w/.axo/uploads/a.png');
  assert.equal(withAttachments('', ['/a', '/b']), 'Attached files:\n- /a\n- /b');
});

test('attachments: names for picked assets', () => {
  assert.equal(nameFor('file:///data/cache/IMG_1234.jpg', 'image/jpeg'), 'IMG_1234.jpg');
  assert.equal(nameFor('content://media/external/images/media/42', 'image/jpeg', 'photo'), 'photo.jpg');
  assert.equal(nameFor('content://x/y/z', null), 'file');
  assert.equal(formatBytes(2048), '2 KB');
  assert.equal(formatBytes(3.5 * 1024 * 1024), '3.5 MB');
});

test('parseAttachments inverts withAttachments', async () => {
  const { parseAttachments, withAttachments } = await import('../src/lib/attachments.ts');
  assert.deepEqual(parseAttachments(withAttachments('look', ['/a/x.png', '/a/y.pdf'])), { text: 'look', paths: ['/a/x.png', '/a/y.pdf'] });
  assert.deepEqual(parseAttachments(withAttachments('', ['/a/x.png'])), { text: '', paths: ['/a/x.png'] });
  assert.deepEqual(parseAttachments('plain'), { text: 'plain', paths: [] });
});

test('sentAgo reads naturally', () => {
  const now = new Date(2026, 10, 30, 15, 0).getTime();
  assert.equal(sentAgo(now - 20_000, now), 'just now');
  assert.equal(sentAgo(now - 5 * 60_000, now), '5 min ago');
  assert.equal(sentAgo(now - 2 * 3600_000, now), '2 h ago');
  assert.match(sentAgo(new Date(2026, 10, 30, 7, 5).getTime(), now), /^Today 7:05/);
  assert.match(sentAgo(new Date(2026, 10, 29, 16, 12).getTime(), now), /^Yesterday 4:12/);
  assert.match(sentAgo(new Date(2026, 10, 20, 9, 0).getTime(), now), /^Nov 20, 9:00/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWatchMessage } from '../src/lib/watch-msg.ts';

const watch = (summary: string) => `[Watch 01abc fired: "build-install-sparkle"]\n\n${summary}\n\nOutput (last 4KB):\n\`\`\`\nok\n\`\`\`\n\nThis is the notification you set up earlier.`;

test('watch results become one line', () => {
  assert.deepEqual(parseWatchMessage(watch('Finished with exit code 0.'), 'watch'), { label: 'build-install-sparkle', tone: 'ok', detail: 'exit 0' });
  assert.deepEqual(parseWatchMessage(watch('Finished with exit code 2.'), 'watch'), { label: 'build-install-sparkle', tone: 'failed', detail: 'exit 2' });
  assert.equal(parseWatchMessage(watch('Hit its 30m time limit without finishing.'), 'watch')!.tone, 'timeout');
  assert.equal(parseWatchMessage(watch('Your watch condition is now true.'), 'watch')!.tone, 'met');
  assert.equal(parseWatchMessage(watch('The job for "x" stopped running without recording an exit code (lost while the node was down).'), 'watch')!.tone, 'lost');
});

test('scheduled messages show their text; other authors are untouched', () => {
  const n = parseWatchMessage('[Scheduled message (every day at 9:00), run 3]\n\nPost the standup summary', 'schedule')!;
  assert.deepEqual(n, { label: 'Post the standup summary', tone: 'scheduled', detail: 'every day at 9:00 · run 3' });
  assert.equal(parseWatchMessage('hi', 'user'), null);
  assert.equal(parseWatchMessage('hi', 'alice'), null);
});

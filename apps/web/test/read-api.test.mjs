import test from 'node:test';
import assert from 'node:assert/strict';
import { readApi, displayName } from '../lib/read-api.ts';

test('missing or blank names have a safe dashboard label', () => {
  for (const name of [undefined, null, '  ']) assert.equal(displayName({ name }), 'Team member');
  assert.equal(displayName({ name: '  Test User ' }), 'Test User');
});

test('retry a connection timeout once with the same request context', async () => {
  let calls = 0;
  const response = await readApi('https://example.test/me', 'test', async (_, options) => {
    assert.equal(options.headers.cookie, 'test');
    assert.equal(options.method, 'GET');
    assert.equal(options.cache, 'no-store');
    if (++calls === 1) throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } });
    return new Response('ok');
  });
  assert.equal(response.status, 200);
  assert.equal(calls, 2);
});

test('persistent unavailable response is returned after one retry', async () => {
  let calls = 0;
  const result = await readApi('test', '', async () => { calls++; return new Response('', { status: 503 }); });
  assert.equal(result.status, 503);
  assert.equal(calls, 2);
});

test('do not retry denied requests or unexpected failures', async () => {
  let calls = 0;
  for (const status of [401, 403, 404, 429, 500]) {
    const r = await readApi('test', '', async () => { calls++; return new Response('', { status }); });
    assert.equal(r.status, status);
  }
  await assert.rejects(readApi('test', '', async () => { calls++; throw new Error('unexpected'); }), /unexpected/);
  assert.equal(calls, 6);
});

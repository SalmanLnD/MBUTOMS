import { test } from 'node:test';
import assert from 'node:assert/strict';
import app from '../sunsetApp.js';

test('sunset keeps only health available and retires operational routes', async () => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = await fetch(`${origin}/api/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: 'sunset', effective: '2026-12-28' });
    for (const [path, method] of [['/api/auth/login','POST'],['/api/trainers','GET'],['/api/attendance','POST'],['/api/ai','POST'],['/api/sheets','GET'],['/api/does-not-exist','GET']]) {
      const response = await fetch(origin + path, { method });
      assert.equal(response.status, 410);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal((await response.json()).effective, '2026-12-28');
    }
  } finally { await new Promise(resolve => server.close(resolve)); }
});

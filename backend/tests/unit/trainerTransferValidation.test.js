import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import router from '../../routes/trainerRoutes.js';

test('exit route validation allows no replacement and validates supplied fields', async (t) => {
  const app = express();
  app.use(express.json());
  for (const action of ['resign', 'relocate', 'permanent-replacement']) {
    const route = router.stack.find((layer) => layer.route?.path === `/:id/${action}`).route;
    // Exercise the actual validation pipeline, stopping before database writes.
    app.post(`/:id/${action}`, ...route.stack.slice(1, -1).map((layer) => layer.handle),
      (req, res) => res.json({ reachedController: true }));
  }
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const post = (action, body) => fetch(`http://127.0.0.1:${server.address().port}/trainer/${action}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  for (const action of ['resign', 'relocate']) {
    for (const successorTrainerId of [undefined, '', '6a44f466c2883bdd966f8ad6']) {
      const response = await post(action, { resignationDate: '2026-11-30', successorTrainerId });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).reachedController, true);
    }
    assert.equal((await post(action, { resignationDate: '2026-11-30', successorTrainerId: 'invalid' })).status, 400);
    assert.equal((await post(action, { resignationDate: 'invalid' })).status, 400);
    assert.equal((await post(action, {})).status, 400);
  }
  assert.equal((await post('permanent-replacement', { effectiveDate: '2026-11-30' })).status, 400);
});

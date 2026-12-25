import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import User from '../../models/User.js';
import AppSetting from '../../models/AppSetting.js';
import authRoutes from '../../routes/authRoutes.js';
import { protect } from '../../middleware/auth.js';
import { SESSION_APP_VERSION } from '../../utils/sessionVersion.js';
import { ManagerFeedback, GuestManagerFeedback } from '../../controllers/managerFeedback.js';

test('trainer feedback is gated only while shared and saved once per account', async t => {
  const previous = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'feedback-test-only';
  t.after(() => {
    if (previous === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previous;
  });
  let open = false;
  const responses = new Map();
  t.mock.method(User, 'findById', id => ({ select: async () => ({
    _id: id, role: id === 'admin' ? 'admin' : 'trainer', isActive: true,
  }) }));
  t.mock.method(AppSetting, 'exists', async () => open);
  t.mock.method(AppSetting, 'updateOne', async (_, update) => { open = update.$set.value; });
  t.mock.method(ManagerFeedback, 'exists', async ({ _id }) => responses.has(_id));
  t.mock.method(ManagerFeedback, 'updateOne', async ({ _id }, update, opts) => {
    assert.equal(opts.upsert, true);
    if (!responses.has(_id)) responses.set(_id, update.$setOnInsert);
  });
  const app = express();
  app.use(express.json());
  app.use('/auth', authRoutes);
  app.get('/private', protect, (req, res) => res.sendStatus(200));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const send = async (id, method = 'GET', body, path = '/auth/manager-feedback', extra = {}) => {
    const token = jwt.sign({ id, sv: 1, av: SESSION_APP_VERSION, ...extra }, process.env.JWT_SECRET);
    const response = await fetch('http://127.0.0.1:' + server.address().port + path, {
      method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return response.status;
  };
  const access = id => send(id, 'GET', undefined, '/private');
  const growth = 'One two three four five six seven eight nine ten';
  const improve = 'நீங்கள் எங்கள் கருத்துகளை கேட்டு எங்களுக்கு இன்னும் கூடுதல் நேரம் ஒதுக்க வேண்டும்';
  const answers = { growth, improve };
  assert.equal(await access('a'), 200);
  assert.equal(await send('a', 'PUT', { open: true }), 403);
  assert.equal(await send('admin', 'PUT', { open: true }), 200);
  assert.equal(await access('a'), 403);
  assert.equal(await access('admin'), 200);
  assert.equal(await send('a', 'POST', answers, undefined, { impersonatedBy: 'admin', impersonatorSv: 1 }), 403);
  for (const field of ['growth', 'improve']) {
    assert.equal(await send('a', 'POST', { ...answers, [field]: 'one two three four five six seven eight nine !!!' }), 400);
  }
  assert.equal(await access('a'), 403);
  assert.equal(await send('a', 'POST', answers), 204);
  assert.equal(await send('a', 'POST', { growth: improve, improve }), 204);
  assert.deepEqual(responses.get('a'), answers);
  assert.equal(await access('a'), 200);
  assert.equal(await send('a'), 403);
  assert.equal(await access('b'), 403);
  assert.equal(await send('admin', 'PUT', { open: false }), 200);
  assert.equal(await access('b'), 200);
  assert.equal(await send('b', 'POST', answers), 409);
});

test('guests can check status and submit feedback with their name while open', async t => {
  let open = false;
  const saved = [];
  t.mock.method(AppSetting, 'exists', async () => open);
  t.mock.method(GuestManagerFeedback, 'create', async doc => { saved.push(doc); return doc; });
  t.mock.method(ManagerFeedback, 'find', () => ({ populate: () => ({ lean: async () => [] }) }));
  t.mock.method(GuestManagerFeedback, 'find', () => ({ sort: () => ({ lean: async () => saved }) }));
  const previous = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'guest-feedback-test-only';
  t.after(() => {
    if (previous === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previous;
  });
  t.mock.method(User, 'findById', id => ({ select: async () => ({ _id: id, role: 'admin', isActive: true }) }));
  const app = express();
  app.use(express.json());
  app.use('/auth', authRoutes);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = 'http://127.0.0.1:' + server.address().port + '/auth/manager-feedback';
  const answers = {
    growth: 'One two three four five six seven eight nine ten',
    improve: 'Eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty',
  };

  let res = await fetch(base + '/status');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { open: false });

  res = await fetch(base + '/guest', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Guest Trainer', ...answers }),
  });
  assert.equal(res.status, 409);

  open = true;
  res = await fetch(base + '/status');
  assert.deepEqual(await res.json(), { open: true });

  res = await fetch(base + '/guest', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'A', ...answers }),
  });
  assert.equal(res.status, 400);

  res = await fetch(base + '/guest', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '  Guest Trainer  ', ...answers }),
  });
  assert.equal(res.status, 204);
  assert.deepEqual(saved, [{ name: 'Guest Trainer', ...answers }]);

  const token = jwt.sign({ id: 'admin', sv: 1, av: SESSION_APP_VERSION }, process.env.JWT_SECRET);
  res = await fetch(base, { headers: { Authorization: 'Bearer ' + token } });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.responses.length, 1);
  assert.equal(data.responses[0].name, 'Guest Trainer');
  assert.equal(data.responses[0].guest, true);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { chatWithAi, AiTimeoutError, AiProviderBusyError } from '../../ai/aiService.js';
import { getAiToolDeclarations } from '../../ai/aiTools.js';
import { selectAiTools } from '../../ai/aiToolSelection.js';
import { createAiController } from '../../ai/aiController.js';

const req = { user: { _id: 'user', role: 'trainer', trainer: 'own' } };
const response = (parts) => ({ candidates: [{ content: { role: 'model', parts } }] });
const run = (generate, extra = {}) => chatWithAi({ message: 'My timetable today', req }, {
  env: {}, client: { models: { generateContent: generate } }, reserveProviderCall: async () => {}, waitForRetry: async () => {}, ...extra,
});

test('clear intents send fewer tools without broadening permissions; unknown requests retain all', () => {
  const tools = getAiToolDeclarations(req);
  const names = (question) => selectAiTools(tools, question).map((tool) => tool.name);
  assert.deepEqual(names('Hello'), []);
  assert.ok(names('What can you do about my attendance?').includes('get_my_attendance'));
  assert.deepEqual(names('My timetable today'), ['get_my_timetable', 'get_trainer_hours']);
  assert.ok(names('Log Arrays slot1 40 present').includes('submit_my_topic_tracker'));
  assert.ok(names('Topic tracker and attendance today').includes('get_topic_tracker'));
  assert.ok(names('Topic tracker and attendance today').includes('get_my_attendance'));
  assert.equal(selectAiTools(tools, 'Help me investigate something'), tools);
  assert.ok(!names('Another trainer timetable').includes('get_trainer_timetable'));
});

test('500, 502, 504 and connection resets get one bounded retry with quota reserved each time', async () => {
  for (const error of [500, 502, 504, 'ECONNRESET']) {
    let attempts = 0; let reservations = 0;
    const result = await run(async (input) => {
      assert.deepEqual(input.config.thinkingConfig, { includeThoughts: false });
      if (++attempts === 1) throw Object.assign(new Error('private'), typeof error === 'number' ? { status: error } : { code: error });
      return response([{ text: 'Ready' }]);
    }, { reserveProviderCall: async () => { reservations++; } });
    assert.equal(result.message, 'Ready'); assert.equal(attempts, 2); assert.equal(reservations, 2);
  }
  let attempts = 0;
  await assert.rejects(run(async () => { attempts++; throw Object.assign(new Error('private'), { status: 500 }); }), AiProviderBusyError);
  assert.equal(attempts, 2);
});

test('empty generation retries once but blocked content is not retried', async () => {
  let attempts = 0;
  assert.equal((await run(async () => ++attempts === 1 ? response([]) : response([{ text: 'Recovered' }]))).message, 'Recovered');
  assert.equal(attempts, 2);
  attempts = 0;
  await assert.rejects(run(async () => { attempts++; return { promptFeedback: { blockReason: 'SAFETY' } }; }));
  assert.equal(attempts, 1);
});

test('individual provider timeouts retry once then return a recognizable timeout', async () => {
  // Keep the test process alive while AbortSignal.timeout's unref'ed timer fires.
  const keepAlive = setInterval(() => {}, 1000); let attempts = 0;
  try {
    await assert.rejects(run(async () => { attempts++; return new Promise(() => {}); }, { attemptTimeoutMs: 10 }), AiTimeoutError);
    assert.equal(attempts, 2);
  } finally { clearInterval(keepAlive); }
});

test('independent reads run together, preserve response order and share duplicate work', async () => {
  let rounds = 0; let started = 0; const resolvers = [];
  const result = run(async (input) => {
    if (++rounds === 1) return response([
      { functionCall: { name: 'get_my_timetable', args: { date: '2026-12-04' }, id: 'one' } },
      { functionCall: { name: 'get_trainer_hours', args: { date: '2026-12-04' }, id: 'two' } },
      { functionCall: { name: 'get_my_timetable', args: { date: '2026-12-04' }, id: 'three' } },
    ]);
    assert.deepEqual(input.contents[2].parts.map((part) => part.functionResponse.id), ['one', 'two', 'three']);
    return response([{ text: 'Ready' }]);
  }, { executeTool: async () => { started++; return new Promise((resolve) => resolvers.push(resolve)); } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(started, 2);
  resolvers.forEach((resolve) => resolve({ hours: 2 }));
  assert.equal((await result).message, 'Ready');
});

test('mixed write batches do not execute any mutations', async () => {
  let executions = 0;
  const result = await run(async () => response([
    { functionCall: { name: 'submit_my_topic_tracker', args: {} } },
    { functionCall: { name: 'get_my_timetable', args: {} } },
  ]), { executeTool: async () => { executions++; } });
  assert.equal(executions, 0); assert.match(result.message, /one completed class/);
});

test('failed AI requests refund the personal question; successes do not', async () => {
  const releases = [];
  const quota = { admit: async () => async (options) => { releases.push(options); } };
  const res = () => ({ status() { return this; }, json() {}, setHeader() {} });
  await createAiController(async () => { throw new AiTimeoutError(); }, quota)({ ...req, body: { message: 'Hello' } }, res());
  await createAiController(async () => ({ message: 'Ready' }), quota)({ ...req, body: { message: 'Hello' } }, res());
  assert.deepEqual(releases, [{ refundQuestion: true }, { refundQuestion: false }]);
});

test('Gemini location rejection returns an actionable error without retrying', async () => {
  let attempts = 0;
  await assert.rejects(run(async () => {
    attempts++;
    throw Object.assign(new Error('User location is not supported for the API use.'), { status: 400 });
  }), { code: 'AI_PROVIDER_LOCATION_UNSUPPORTED' });
  assert.equal(attempts, 1);
});

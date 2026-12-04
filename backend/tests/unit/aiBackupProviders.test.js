import test from 'node:test';
import assert from 'node:assert/strict';
import { createAiBackupProviders } from '../../ai/aiBackupProviders.js';
import { chatWithAi, AiUnavailableError } from '../../ai/aiService.js';

const req = { user: { _id: 'user', trainer: 'trainer', role: 'trainer' } };
const tool = { name: 'lookup', description: 'Read data', parameters: { type: 'OBJECT', properties: { date: { type: 'STRING' } }, required: ['date'] } };

test('unconfigured backups are skipped and Claude accepts a tool roundtrip', async () => {
  assert.equal(createAiBackupProviders({}).length, 0);
  let body;
  const [provider] = createAiBackupProviders({ ANTHROPIC_API_KEY: 'secret', ANTHROPIC_MODEL: 'model' }, async (url, request) => {
    body = JSON.parse(request.body);
    assert.equal(request.headers['x-api-key'], 'secret');
    return Response.json({ content: [{ type: 'tool_use', id: 'new-call', name: 'lookup', input: { date: '2026-12-04' } }] });
  });
  const result = await provider({ system: 'system', tools: [tool], contents: [
    { role: 'user', parts: [{ text: 'Question' }] },
    { role: 'model', parts: [{ text: 'Checking' }, { functionCall: { name: 'lookup', args: { date: '2026-12-04' } } }] },
    { role: 'user', parts: [{ functionResponse: { name: 'lookup', response: { count: 2 } } }] },
  ] });
  assert.equal(body.tools[0].input_schema.properties.date.type, 'string');
  assert.equal(body.messages[1].content[1].id, body.messages[2].content[0].tool_use_id);
  assert.equal(result[0].functionCall.id, 'new-call');
});

test('GPT receives tool results and no provider-specific thought metadata', async () => {
  let body;
  const [provider] = createAiBackupProviders({ OPENAI_API_KEY: 'secret' }, async (url, request) => {
    body = JSON.parse(request.body);
    return Response.json({ choices: [{ message: { content: 'Done', tool_calls: [{ id: 'next', function: { name: 'lookup', arguments: '{"date":"2026-12-04"}' } }] } }] });
  });
  const result = await provider({ system: 'system', tools: [tool], contents: [
    { role: 'user', parts: [{ text: 'Question' }] },
    { role: 'model', parts: [{ thought: true, text: 'hidden reasoning' }, { functionCall: { id: 'call', name: 'lookup', args: {} }, thoughtSignature: 'private-signature' }] },
    { role: 'user', parts: [{ functionResponse: { id: 'call', name: 'lookup', response: { count: 2 } } }] },
  ] });
  assert.equal(body.store, false);
  assert.equal(body.messages[3].tool_call_id, 'call');
  assert.ok(!JSON.stringify(body).includes('hidden reasoning'));
  assert.ok(!JSON.stringify(body).includes('private-signature'));
  assert.deepEqual(result[1].functionCall.args, { date: '2026-12-04' });
});

test('Claude can answer when Gemini is unconfigured, and empty Claude falls back to GPT', async () => {
  let calls = 0;
  const result = await chatWithAi({ message: 'Hello', req }, {
    env: { ANTHROPIC_API_KEY: 'anthropic', OPENAI_API_KEY: 'openai' }, reserveProviderCall: async () => {},
    fetch: async () => ++calls === 1 ? Response.json({ content: [] }) : Response.json({ choices: [{ message: { content: 'Ready' } }] }),
  });
  assert.equal(result.message, 'Ready'); assert.equal(calls, 2);
  const direct = await chatWithAi({ message: 'Hello', req }, {
    env: { ANTHROPIC_API_KEY: 'anthropic' }, reserveProviderCall: async () => {},
    fetch: async () => Response.json({ content: [{ type: 'text', text: 'Claude ready' }] }),
  });
  assert.equal(direct.message, 'Claude ready');
});

test('all provider failures return a safe unavailable error', async () => {
  let attempts = 0;
  await assert.rejects(chatWithAi({ message: 'Hello', req }, {
    env: { ANTHROPIC_API_KEY: 'anthropic-secret', OPENAI_API_KEY: 'openai-secret' }, reserveProviderCall: async () => {},
    fetch: async () => { attempts++; return new Response('private error detail', { status: 503 }); },
  }), AiUnavailableError);
  assert.equal(attempts, 2);
});

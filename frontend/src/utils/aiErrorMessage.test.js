import test from 'node:test';
import assert from 'node:assert/strict';
import { aiErrorMessage } from './aiErrorMessage.js';

test('Sallu distinguishes quota, overload, timeout and connection errors', () => {
  assert.equal(aiErrorMessage({ response: { status: 503, data: { code: 'AI_PROVIDER_BUSY', message: 'Gemini is experiencing high demand.' } } }), 'Gemini is experiencing high demand.');
  assert.match(aiErrorMessage({ code: 'ECONNABORTED' }), /check Topic Tracker/);
  assert.match(aiErrorMessage({ response: { status: 504 } }), /too long/);
  assert.match(aiErrorMessage({}), /server may be waking/);
  assert.match(aiErrorMessage({ response: { status: 429 } }), /request limit/);
  assert.ok(!aiErrorMessage({ response: { status: 500, data: { message: 'private server stack' } } }).includes('private'));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { resumePetAudio, playPunchSound } from './salluPetBehavior.js';

test('blocked browser audio times out and remains retryable', async () => {
  const ctx = { state: 'suspended', resume: () => new Promise(() => {}) };
  await assert.rejects(resumePetAudio(ctx, { timeoutMs: 5 }), /Test sound/);
  ctx.resume = async () => { ctx.state = 'running'; };
  assert.equal(await resumePetAudio(ctx), true);
});

test('muting while audio resumes prevents queued sounds', async () => {
  let allowed = true;
  const ctx = { state: 'suspended', resume: async () => { allowed = false; ctx.state = 'running'; } };
  assert.equal(await playPunchSound(ctx, { canPlay: () => allowed }), false);
  assert.equal(await resumePetAudio(ctx, { canPlay: () => false }), false);
});

import { GoogleGenAI } from '@google/genai';
import { setTimeout as wait } from 'node:timers/promises';
import { buildAiPrompt } from './aiPrompt.js';
import { executeAiTool, getAiToolDeclarations } from './aiTools.js';
import { aiQuota, AiQuotaError } from './aiQuota.js';
import { createAiBackupProviders } from './aiBackupProviders.js';
import { selectAiTools } from './aiToolSelection.js';

export const AI_UNAVAILABLE_MESSAGE = 'Sallu is temporarily unavailable. Please try again.';
export const MAX_TOOL_ROUNDS = 3;
export const MAX_TOOL_CALLS = 8;

export class AiUnavailableError extends Error {
  constructor() { super(AI_UNAVAILABLE_MESSAGE); this.code = 'AI_UNAVAILABLE'; }
}

export class AiTimeoutError extends AiUnavailableError {
  constructor() { super(); this.code = 'AI_TIMEOUT'; this.message = 'Sallu took too long to respond. Please try a shorter question or one trainer/date at a time. If you were saving, check Topic Tracker before retrying.'; }
}

export class AiProviderBusyError extends AiUnavailableError {
  constructor() {
    super();
    this.code = 'AI_PROVIDER_BUSY';
    this.message = 'Gemini is experiencing high demand. Please wait about 30 seconds, then retry.';
  }
}

const withinDeadline = (work, signal) => new Promise((resolve, reject) => {
  const abort = () => reject(new AiTimeoutError());
  if (signal.aborted) return abort();
  signal.addEventListener('abort', abort, { once: true });
  Promise.resolve(work).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
});

// Never return provider exceptions. Redact known configured secrets even if a provider echoes them.
export const redactAiText = (text, env = process.env) => {
  let cleaned = String(text);
  for (const key of ['GEMINI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'JWT_SECRET', 'MONGODB_URI', 'SHEETS_EXPORT_KEY', 'TOPIC_TRACKER_EXPORT_KEY']) {
    const secret = env[key]?.trim();
    if (secret && secret.length >= 4) cleaned = cleaned.split(secret).join('[redacted]');
  }
  return cleaned.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted]')
    .replace(/\bAIza[A-Za-z0-9_-]{30,}\b/g, '[redacted]');
};

export const chatWithAi = async ({ message, req }, deps = {}) => {
  const env = deps.env || process.env;
  const backups = createAiBackupProviders(env, deps.fetch);
  const hasGemini = env.GEMINI_API_KEY?.trim() || deps.client;
  if (!hasGemini && !backups.length) throw new AiUnavailableError();
  if (env.GEMINI_MODEL?.trim() && env.GEMINI_MODEL.trim() !== 'gemini-3.1-flash-lite') throw new AiUnavailableError();
  const client = deps.client || (hasGemini && new GoogleGenAI({ apiKey: env.GEMINI_API_KEY.trim(), httpOptions: { timeout: 20_000, retryOptions: { attempts: 1 } } }));
  const reserve = deps.reserveProviderCall || aiQuota.reserveProviderCall;
  const execute = deps.executeTool || executeAiTool;
  const now = deps.now || new Date();
  const tools = selectAiTools(getAiToolDeclarations(req), message);
  const contents = [{ role: 'user', parts: [{ text: redactAiText(message, env) }] }];
  const signal = AbortSignal.timeout(45_000);
  let callCount = 0;
  let overloadRetries = 0;
  const readResults = new Map();
  let provider = client ? -1 : 0;
  const system = buildAiPrompt(req.user, now);
  try {
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
      // UTF-8 byte count conservatively bounds text tokens, including schemas/history.
      const inputUpperBound = Buffer.byteLength(JSON.stringify({ contents, tools, system }), 'utf8') + 1024;
      const generate = async () => {
        const attemptSignal = AbortSignal.any([signal, AbortSignal.timeout(deps.attemptTimeoutMs || (backups.length ? 12_000 : 18_000))]);
        if (provider >= 0) {
          const parts = await withinDeadline(backups[provider]({
            contents, system, tools: round === MAX_TOOL_ROUNDS ? [] : tools, signal: attemptSignal,
          }), attemptSignal);
          return { role: 'model', parts };
        }
        const response = await withinDeadline(client.models.generateContent({
        model: env.GEMINI_MODEL?.trim() || 'gemini-3.1-flash-lite', contents,
        config: {
          systemInstruction: system,
          ...(tools.length ? { tools: [{ functionDeclarations: tools }],
            toolConfig: { functionCallingConfig: { mode: round === MAX_TOOL_ROUNDS ? 'NONE' : 'AUTO' } } } : {}),
          automaticFunctionCalling: { disable: true },
          temperature: 0.1, maxOutputTokens: 1200,
          thinkingConfig: { includeThoughts: false },
          abortSignal: attemptSignal,
        },
        }), attemptSignal);
        const candidate = response.candidates?.[0];
        if (response.promptFeedback?.blockReason || ['SAFETY', 'PROHIBITED_CONTENT', 'RECITATION'].includes(candidate?.finishReason)) {
          throw Object.assign(new AiUnavailableError(), { code: 'AI_RESPONSE_BLOCKED' });
        }
        return candidate?.content;
      };
      let content;
      while (true) {
        // Every provider attempt consumes the shared budget. Quota failures stop the request.
        await withinDeadline(reserve(inputUpperBound), signal);
        try {
          content = await generate();
          if (!content?.parts?.some((part) => part.functionCall || (part.text?.trim() && !part.thought))) throw Object.assign(new AiUnavailableError(), { code: 'AI_EMPTY_RESPONSE' });
          break;
        } catch (error) {
          const providerReason = provider === -1 && Number(error?.status) === 400
            ? String(error.message).match(/\b(API_KEY_INVALID|API_KEY_EXPIRED|API_KEY_SERVICE_BLOCKED|API_KEY_HTTP_REFERRER_BLOCKED|API_KEY_IP_ADDRESS_BLOCKED|CONSUMER_INVALID|SERVICE_DISABLED)\b/)?.[1]
            : undefined;
          // Log the provider explanation only for the synthetic, tool-free smoke test.
          let smokeTestDetail;
          if (process.env.NODE_ENV === 'production' && message === 'Hello' && !tools.length && provider === -1 && Number(error?.status) === 400) {
            try {
              const detail = JSON.parse(error.message).error?.message;
              if (typeof detail === 'string') smokeTestDetail = redactAiText(detail, env).slice(0, 240);
            } catch { /* Non-JSON errors do not include a provider explanation. */ }
          }
          if (process.env.NODE_ENV === 'production') console.warn('Sallu provider attempt failed', {
            provider: provider === -1 ? 'gemini' : 'backup', round, status: Number(error?.status) || null,
            ...(providerReason ? { reason: providerReason } : {}),
            ...(smokeTestDetail ? { smokeTestDetail } : {}),
            code: ['AI_TIMEOUT', 'AI_EMPTY_RESPONSE', 'AI_RESPONSE_BLOCKED'].includes(error?.code) ? error.code : 'PROVIDER_ERROR',
          });
          if (signal.aborted) throw error;
          if (provider + 1 < backups.length) {
            provider += 1;
            continue;
          }
          const status = Number(error?.status || error?.code);
          const transient = [500, 502, 503, 504].includes(status) || error instanceof AiTimeoutError
            || ['AI_EMPTY_RESPONSE', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'].includes(error?.code)
            || ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'].includes(error?.cause?.code)
            || (error instanceof TypeError && error.message === 'fetch failed');
          if (provider !== -1 || !transient || overloadRetries >= 1) throw error;
          overloadRetries += 1;
          await withinDeadline((deps.waitForRetry || wait)(500 + Math.floor(Math.random() * 250), undefined, { signal }), signal);
        }
      }
      if (!content?.parts?.length) throw new AiUnavailableError();
      const calls = content.parts.filter((part) => part.functionCall).map((part) => part.functionCall);
      if (!calls.length) {
        const answer = content.parts.filter((part) => part.text && !part.thought).map((part) => part.text).join('\n').trim();
        if (!answer) throw new AiUnavailableError();
        return { message: redactAiText(answer, env), toolCalls: [] };
      }
      if (round === MAX_TOOL_ROUNDS || calls.length > 4 || callCount + calls.length > MAX_TOOL_CALLS) {
        return { message: 'Sallu reached its lookup limit. Please ask a more specific question.', toolCalls: [] };
      }
      callCount += calls.length;
      const writeCalls = calls.filter((call) => call.name === 'submit_my_topic_tracker');
      if (writeCalls.length && calls.length !== 1) return { message: 'Please send one completed class at a time with its topic, slot and present count.', toolCalls: [] };
      // Preserve Google's opaque thought signatures for function-call continuity, never expose them.
      contents.push(content);
      const results = await Promise.all(calls.map(async (call) => {
        let result;
        const args = call.args || {};
        const key = JSON.stringify([call.name, Object.entries(args).sort(([a], [b]) => a.localeCompare(b))]);
        try {
          const work = () => withinDeadline(execute(call.name, args, { ...req, headers: req.headers, aiUserMessage: message }, { now, signal }), signal);
          if (writeCalls.length) result = await work();
          else {
            if (!readResults.has(key)) readResults.set(key, work());
            result = await readResults.get(key);
            if (result?.error) readResults.delete(key);
          }
        } catch {
          readResults.delete(key);
          result = { error: 'unavailable', message: call.name === 'submit_my_topic_tracker'
            ? 'The save could not be verified. Check Topic Tracker before retrying.'
            : 'Live data could not be retrieved. Do not invent an answer.' };
        }
        return result;
      }));
      // Return write outcomes directly; a provider failure must not hide a save.
      if (writeCalls.length) return { ...results[0], toolCalls: [] };
      const parts = calls.map((call, index) => {
        const result = results[index];
        if (signal.aborted) throw new AiTimeoutError();
        const serialized = redactAiText(JSON.stringify(result), env);
        const safeResult = serialized.length <= 40_000 ? JSON.parse(serialized)
          : { error: 'too_many_records', message: 'Narrow the question; the result exceeds the safe response size.' };
        return { functionResponse: { name: call.name, ...(call.id ? { id: call.id } : {}), response: safeResult } };
      });
      contents.push({ role: 'user', parts });
    }
    throw new AiUnavailableError();
  } catch (error) {
    if (error instanceof AiQuotaError) throw error;
    if (error instanceof AiTimeoutError) throw error;
    if (provider >= 0) throw new AiUnavailableError();
    if ([500, 502, 503, 504].includes(Number(error?.status || error?.code))) throw new AiProviderBusyError();
    if (error?.status === 429 || error?.code === 429) throw new AiQuotaError('AI_PROVIDER_LIMIT', 'Gemini’s free quota is temporarily exhausted. Please wait before trying again.');
    throw new AiUnavailableError();
  }
};

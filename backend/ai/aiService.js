import { GoogleGenAI } from '@google/genai';
import { setTimeout as wait } from 'node:timers/promises';
import { buildAiPrompt } from './aiPrompt.js';
import { executeAiTool, getAiToolDeclarations } from './aiTools.js';
import { aiQuota, AiQuotaError } from './aiQuota.js';
import { createAiBackupProviders } from './aiBackupProviders.js';

export const AI_UNAVAILABLE_MESSAGE = 'Sallu is temporarily unavailable. Please try again.';
export const MAX_TOOL_ROUNDS = 3;
export const MAX_TOOL_CALLS = 8;

export class AiUnavailableError extends Error {
  constructor() { super(AI_UNAVAILABLE_MESSAGE); }
}

export class AiProviderBusyError extends AiUnavailableError {
  constructor() {
    super();
    this.code = 'AI_PROVIDER_BUSY';
    this.message = 'Gemini is experiencing high demand. Please wait about 30 seconds, then retry.';
  }
}

const withinDeadline = (work, signal) => new Promise((resolve, reject) => {
  const abort = () => reject(new AiUnavailableError());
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
  const client = deps.client || (hasGemini && new GoogleGenAI({ apiKey: env.GEMINI_API_KEY, httpOptions: { timeout: 20_000, retryOptions: { attempts: 1 } } }));
  const reserve = deps.reserveProviderCall || aiQuota.reserveProviderCall;
  const execute = deps.executeTool || executeAiTool;
  const now = deps.now || new Date();
  const tools = getAiToolDeclarations(req);
  const contents = [{ role: 'user', parts: [{ text: redactAiText(message, env) }] }];
  const signal = AbortSignal.timeout(45_000);
  let callCount = 0;
  let overloadRetries = 0;
  let provider = client ? -1 : 0;
  const system = buildAiPrompt(req.user, now);
  try {
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
      // UTF-8 byte count conservatively bounds text tokens, including schemas/history.
      const inputUpperBound = Buffer.byteLength(JSON.stringify({ contents, tools, system }), 'utf8') + 1024;
      const generate = async () => {
        const attemptSignal = backups.length ? AbortSignal.any([signal, AbortSignal.timeout(12_000)]) : signal;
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
          tools: [{ functionDeclarations: tools }],
          toolConfig: { functionCallingConfig: { mode: round === MAX_TOOL_ROUNDS ? 'NONE' : 'AUTO' } },
          automaticFunctionCalling: { disable: true },
          temperature: 0.1, maxOutputTokens: 1200,
          thinkingConfig: { includeThoughts: false },
          abortSignal: attemptSignal,
        },
        }), attemptSignal);
        return response.candidates?.[0]?.content;
      };
      let content;
      while (true) {
        // Every provider attempt consumes the shared budget. Quota failures stop the request.
        await withinDeadline(reserve(inputUpperBound), signal);
        try {
          content = await generate();
          if (!content?.parts?.some((part) => part.functionCall || (part.text?.trim() && !part.thought))) throw new AiUnavailableError();
          break;
        } catch (error) {
          if (signal.aborted) throw error;
          if (provider + 1 < backups.length) {
            provider += 1;
            continue;
          }
          if (provider !== -1 || Number(error?.status || error?.code) !== 503 || overloadRetries >= 1) throw error;
          overloadRetries += 1;
          await withinDeadline((deps.waitForRetry || wait)(1000 + Math.floor(Math.random() * 500), undefined, { signal }), signal);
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
      // Preserve Google's opaque thought signatures for function-call continuity, never expose them.
      contents.push(content);
      const parts = [];
      for (const call of calls) {
        let result;
        try {
          result = await withinDeadline(execute(call.name, call.args || {}, { ...req, headers: req.headers, aiUserMessage: message }, { now, signal }), signal);
        } catch {
          result = { error: 'unavailable', message: call.name === 'submit_my_topic_tracker'
            ? 'The save could not be verified. Check Topic Tracker before retrying.'
            : 'Live data could not be retrieved. Do not invent an answer.' };
        }
        // Return write outcomes directly; a provider failure must not hide a save.
        if (call.name === 'submit_my_topic_tracker') return { ...result, toolCalls: [] };
        if (signal.aborted) throw new AiUnavailableError();
        const serialized = redactAiText(JSON.stringify(result), env);
        const safeResult = serialized.length <= 40_000 ? JSON.parse(serialized)
          : { error: 'too_many_records', message: 'Narrow the question; the result exceeds the safe response size.' };
        parts.push({ functionResponse: { name: call.name, ...(call.id ? { id: call.id } : {}), response: safeResult } });
      }
      contents.push({ role: 'user', parts });
    }
    throw new AiUnavailableError();
  } catch (error) {
    if (error instanceof AiQuotaError) throw error;
    if (provider >= 0) throw new AiUnavailableError();
    if (Number(error?.status || error?.code) === 503) throw new AiProviderBusyError();
    if (error?.status === 429 || error?.code === 429) throw new AiQuotaError('AI_PROVIDER_LIMIT', 'Gemini’s free quota is temporarily exhausted. Please wait before trying again.');
    throw new AiUnavailableError();
  }
};

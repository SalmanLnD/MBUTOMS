const schema = (parameters) => ({
  ...parameters,
  type: parameters.type.toLowerCase(),
  ...(parameters.properties && {
    properties: Object.fromEntries(Object.entries(parameters.properties).map(([name, property]) => [name, schema(property)])),
  }),
});

const claudeMessages = (contents) => contents.map(({ role, parts }, turn) => ({
  role: role === 'model' ? 'assistant' : 'user',
  content: parts.flatMap((part, index) => {
    if (part.functionCall) {
      const { id, name, args } = part.functionCall;
      const callIndex = parts.slice(0, index).filter((entry) => entry.functionCall).length;
      return { type: 'tool_use', id: id || `call_${turn}_${callIndex}`, name, input: args || {} };
    }
    if (part.functionResponse) {
      const { id, response } = part.functionResponse;
      return { type: 'tool_result', tool_use_id: id || `call_${turn - 1}_${index}`, content: JSON.stringify(response) };
    }
    return part.text && !part.thought ? [{ type: 'text', text: part.text }] : [];
  }),
}));

const openAiMessages = (contents) => claudeMessages(contents).flatMap(({ role, content }) => {
  if (content[0]?.type === 'tool_result') {
    return content.map(({ tool_use_id, content: result }) => ({ role: 'tool', tool_call_id: tool_use_id, content: result }));
  }
  const calls = content.filter((block) => block.type === 'tool_use');
  return [{
    role,
    content: content.filter((block) => block.type === 'text').map((block) => block.text).join('\n') || null,
    ...(calls.length && { tool_calls: calls.map(({ id, name, input }) => ({
      id, type: 'function', function: { name, arguments: JSON.stringify(input) },
    })) }),
  }];
});

export const createAiBackupProviders = (env, fetchRequest = fetch) => {
  const providers = [];
  const post = async (url, headers, body, signal) => {
    const response = await fetchRequest(url, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body), signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw Object.assign(new Error('AI provider request failed'), { status: response.status });
    }
    return response.json();
  };
  if (env.ANTHROPIC_API_KEY?.trim()) providers.push(async ({ contents, system, tools, signal }) => {
    const response = await post('https://api.anthropic.com/v1/messages', {
      'x-api-key': env.ANTHROPIC_API_KEY.trim(), 'anthropic-version': '2023-06-01',
    }, {
      model: env.ANTHROPIC_MODEL?.trim() || 'claude-haiku-4-5', system, max_tokens: 1200,
      messages: claudeMessages(contents),
      ...(tools.length && { tools: tools.map(({ name, description, parameters }) => ({
        name, description, input_schema: schema(parameters),
      })) }),
    }, signal);
    return response.content.flatMap(({ type, text, id, name, input }) => {
      if (type === 'text') return [{ text }];
      if (type === 'tool_use') return [{ functionCall: { id, name, args: input } }];
      return [];
    });
  });
  if (env.OPENAI_API_KEY?.trim()) providers.push(async ({ contents, system, tools, signal }) => {
    const response = await post('https://api.openai.com/v1/chat/completions', {
      authorization: `Bearer ${env.OPENAI_API_KEY.trim()}`,
    }, {
      model: env.OPENAI_MODEL?.trim() || 'gpt-5.4-mini', max_completion_tokens: 1200, store: false,
      messages: [{ role: 'system', content: system }, ...openAiMessages(contents)],
      ...(tools.length && { tools: tools.map(({ name, description, parameters }) => ({
        type: 'function', function: { name, description, parameters: schema(parameters) },
      })) }),
    }, signal);
    const message = response.choices?.[0]?.message;
    return [
      ...(message?.content ? [{ text: message.content }] : []),
      ...(message?.tool_calls || []).map(({ id, function: call }) => ({
        functionCall: { id, name: call.name, args: JSON.parse(call.arguments) },
      })),
    ];
  });
  return providers;
};

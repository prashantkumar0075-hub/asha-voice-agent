// Streams one assistant turn from an OpenAI-compatible chat API (Gemini by default),
// speaking text as it arrives and running tool calls in a loop.
const OpenAI = require('openai');

function createClient(llm) {
  return new OpenAI({ apiKey: llm.apiKey || 'missing-key', baseURL: llm.baseURL, maxRetries: 1, timeout: 20000 });
}

/**
 * @param {object} p
 * @param {OpenAI} p.client
 * @param {object} p.llm config
 * @param {Array} p.messages conversation, mutated in place
 * @param {Array} p.tools
 * @param {(name, args) => Promise<object>} p.runTool
 * @param {(text: string) => void} p.onText  each text delta
 * @param {AbortSignal} p.signal
 * @param {number} [p.maxSteps]
 * @returns {Promise<{text: string, aborted: boolean}>}
 */
async function streamTurn({ client, llm, messages, tools, runTool, onText, signal, maxSteps = 6, onToolCall }) {
  let spoken = '';
  let useReasoning = !!llm.reasoningEffort;
  for (let step = 0; step < maxSteps; step++) {
    const body = { model: llm.model, messages, tools, stream: true, temperature: llm.temperature };
    if (useReasoning) body.reasoning_effort = llm.reasoningEffort;
    let stream;
    try {
      stream = await client.chat.completions.create(body, { signal });
    } catch (err) {
      if (signal?.aborted) return { text: spoken, aborted: true };
      if (useReasoning && err?.status === 400) { useReasoning = false; step--; continue; } // provider rejected reasoning_effort
      throw err;
    }

    let text = '';
    const calls = [];
    try {
      for await (const chunk of stream) {
        const delta = chunk.choices?.[0]?.delta;
        if (!delta) continue;
        if (delta.content) { text += delta.content; onText(delta.content); }
        for (const tc of delta.tool_calls || []) {
          const i = Number.isInteger(tc.index) ? tc.index : (tc.id ? calls.length : Math.max(0, calls.length - 1));
          calls[i] ||= { id: tc.id || `call_${step}_${i}`, type: 'function', function: { name: '', arguments: '' } };
          if (tc.id) calls[i].id = tc.id;
          if (tc.function?.name) calls[i].function.name += tc.function.name;
          if (tc.function?.arguments) calls[i].function.arguments += tc.function.arguments;
          // Keep provider extras (for example Gemini thought signatures in extra_content) so they are sent back.
          for (const [k, v] of Object.entries(tc)) if (!['index', 'id', 'type', 'function'].includes(k) && v != null) calls[i][k] = mergeDeep(calls[i][k], v);
        }
      }
    } catch (err) {
      if (signal?.aborted) return { text: spoken + text, aborted: true };
      throw err;
    }
    spoken += text;
    if (signal?.aborted) return { text: spoken, aborted: true };

    const toolCalls = calls.filter(Boolean);
    if (!toolCalls.length) {
      messages.push({ role: 'assistant', content: text });
      return { text: spoken, aborted: false };
    }
    messages.push({ role: 'assistant', content: text || null, tool_calls: toolCalls });
    for (const call of toolCalls) {
      let args = {};
      try { args = call.function.arguments ? JSON.parse(call.function.arguments) : {}; } catch { args = {}; }
      let result;
      try { result = await runTool(call.function.name, args); } catch (e) { result = { error: `Tool failed: ${e.message}` }; }
      onToolCall?.(call.function.name, args, result);
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
    }
    if (signal?.aborted) return { text: spoken, aborted: true };
  }
  return { text: spoken, aborted: false };
}

function mergeDeep(a, b) {
  if (a && typeof a === 'object' && b && typeof b === 'object' && !Array.isArray(b)) {
    const out = { ...a };
    for (const [k, v] of Object.entries(b)) out[k] = mergeDeep(a[k], v);
    return out;
  }
  return b;
}

module.exports = { createClient, streamTurn };

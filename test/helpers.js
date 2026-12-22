const http = require('http');
const OpenAI = require('openai');

/** A fake OpenAI-compatible streaming server. script(body, n) returns { status?, chunks?, delayMs? }. */
function mockLLM(script) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      const body = JSON.parse(raw || '{}');
      requests.push(body);
      const plan = script(body, requests.length - 1) || {};
      if (plan.status && plan.status !== 200) {
        res.writeHead(plan.status, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: plan.message || 'error' } }));
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const delta of plan.chunks || []) {
        if (res.destroyed) return;
        res.write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 0, model: 'mock', choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
        if (plan.delayMs) await new Promise((r) => setTimeout(r, plan.delayMs));
      }
      if (!res.destroyed) { res.write('data: [DONE]\n\n'); res.end(); }
    });
  });
  return new Promise((resolve) => server.listen(0, () => {
    const baseURL = `http://127.0.0.1:${server.address().port}/v1`;
    resolve({ server, requests, baseURL, client: new OpenAI({ apiKey: 'test', baseURL, maxRetries: 0 }) });
  }));
}

const text = (s) => s.split(/(?<= )/).map((content) => ({ content }));
const toolCall = (name, args, id = 'call_1', index = 0) => ({ tool_calls: [{ index, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });

/** Connect a fake Twilio Conversation Relay client. */
async function relayClient(port) {
  const WebSocket = require('ws');
  const ws = new WebSocket(`ws://127.0.0.1:${port}/relay`);
  const received = [];
  const waiters = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d.toString());
    received.push(m);
    for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
  });
  await new Promise((r) => ws.on('open', r));
  return {
    ws, received,
    send: (m) => ws.send(JSON.stringify(m)),
    waitFor: (pred, ms = 4000) => {
      const hit = received.find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const w = { pred, resolve };
        waiters.push(w);
        setTimeout(() => reject(new Error('timed out waiting for message')), ms);
      });
    },
    spoken: () => received.filter((m) => m.type === 'text').map((m) => m.token).join(''),
  };
}

const setupMsg = (over = {}) => ({ type: 'setup', sessionId: 'VX1', accountSid: 'AC1', callSid: 'CA123', from: '+919811122233', to: '+14155550100', callType: 'PSTN', direction: 'inbound', callStatus: 'RINGING', customParameters: { mode: 'inbound' }, ...over });

module.exports = { mockLLM, text, toolCall, relayClient, setupMsg };

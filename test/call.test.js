const test = require('node:test');
const assert = require('node:assert/strict');
const twilio = require('twilio');
const { createApp } = require('../src/server');
const { Store } = require('../src/store');
const { mockLLM, text, toolCall, relayClient, setupMsg } = require('./helpers');

const NOW = new Date('2026-12-22T10:50:00Z');
const llmCfg = (baseURL) => ({ apiKey: 'test', baseURL, model: 'gemini-2.5-flash', reasoningEffort: 'none', temperature: 0.3 });

async function start(script, extra = {}) {
  const mock = await mockLLM(script);
  const store = new Store({ now: () => NOW });
  const { server } = createApp({
    store, llmClient: mock.client,
    config: { llm: llmCfg(mock.baseURL), twilio: { accountSid: '', authToken: '', phoneNumber: '' }, humanAgentNumber: '', publicBaseUrl: '', ...extra.config },
    sessionOptions: { now: () => NOW, endDelayMs: () => 0 },
  });
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  const stop = async () => { await new Promise((r) => server.close(r)); mock.server.close(); };
  return { mock, store, server, port, stop };
}

test('a full booking call: search, quote, slots, read-back, booking with caller phone', async () => {
  const steps = [
    { chunks: [...text('One moment, let me check. '), toolCall('search_tests', { query: 'sugar and cholesterol' })] },
    { chunks: text('We have Fasting Blood Sugar for 120 rupees and Lipid Profile for 600 rupees. Shall I add both?') },
    { chunks: [toolCall('get_quote', { test_codes: ['FBS', 'LIPID'], age: 67 }, 'q1')] },
    { chunks: [toolCall('get_available_slots', { pincode: '122002', date: 'tomorrow', fasting_required: true }, 's1')] },
    { chunks: text('Tomorrow I have 6:30 AM, 7:30 AM or 8:30 AM. Which suits you?') },
    { chunks: [toolCall('book_home_collection', { patient_name: 'Kamla Devi', age: 67, address: 'B-7, DLF Phase 1, Gurugram', pincode: '122002', date: '2026-12-23', slot_start: '07:30', test_codes: ['FBS', 'LIPID'], caller_confirmed: true }, 'b1')] },
    { chunks: text('Booked! Your booking ID is M D 4 8 2 3 1.') },
  ];
  const t = await start((body, n) => steps[n]);
  const c = await relayClient(t.port);
  c.send(setupMsg());
  c.send({ type: 'prompt', voicePrompt: 'I need a sugar and cholesterol test for my mother.', lang: 'en-IN', last: true });
  await c.waitFor((m) => m.type === 'text' && m.last === true);
  assert.match(c.spoken(), /One moment, let me check\. We have Fasting Blood Sugar/);

  c.received.length = 0;
  c.send({ type: 'prompt', voicePrompt: 'Yes, she is 67, pincode 1 2 2 0 0 2, tomorrow.', last: true });
  await c.waitFor((m) => m.type === 'text' && m.last === true);
  assert.match(c.spoken(), /6:30 AM/);

  c.received.length = 0;
  c.send({ type: 'prompt', voicePrompt: 'Yes, 7:30. Confirm it.', last: true });
  await c.waitFor((m) => m.type === 'text' && m.last === true);

  const booked = [...t.store.bookings.values()].find((b) => b.patientName === 'Kamla Devi');
  assert.ok(booked, 'booking was created');
  assert.equal(booked.phone, '+919811122233');
  assert.equal(booked.total, 748);
  // The model saw the system prompt, the welcome greeting, tool definitions and tool results.
  const last = t.mock.requests.at(-1);
  assert.equal(last.messages[0].role, 'system');
  assert.match(last.messages[0].content, /Asha/);
  assert.match(last.messages[0].content, /already greeted the caller/);
  assert.equal(last.messages[1].role, 'user');
  assert.equal(last.model, 'gemini-2.5-flash');
  assert.equal(last.reasoning_effort, 'none');
  assert.ok(last.tools.some((x) => x.function.name === 'book_home_collection'));
  const toolMsg = last.messages.filter((m) => m.role === 'tool').at(-1);
  assert.match(toolMsg.content, /prep_instructions/);
  c.ws.close();
  await t.stop();
});

test('booking is refused unless the caller confirmed', async () => {
  const steps = [
    { chunks: [toolCall('book_home_collection', { patient_name: 'Raj', age: 40, address: 'Flat 3, Sector 43, Gurugram', pincode: '122009', date: '2026-12-23', slot_start: '07:30', test_codes: ['CBC'], caller_confirmed: false })] },
    { chunks: text('Let me read that back first.') },
  ];
  const t = await start((b, n) => steps[n]);
  const c = await relayClient(t.port);
  c.send(setupMsg());
  c.send({ type: 'prompt', voicePrompt: 'Book it', last: true });
  await c.waitFor((m) => m.type === 'text' && m.last);
  assert.equal([...t.store.bookings.values()].some((b) => b.patientName === 'Raj'), false);
  assert.match(t.mock.requests[1].messages.at(-1).content, /Read the details back/);
  c.ws.close();
  await t.stop();
});

test('interruption stops speech and keeps only what the caller heard', async () => {
  const long = text('Our Senior Citizen Full Body Checkup covers blood count, sugar, cholesterol, thyroid, liver, kidney and vitamins, and it costs 2,999 rupees before the discount. ');
  const t = await start((b, n) => (n === 0 ? { chunks: long, delayMs: 60 } : { chunks: text('Sure, the thyroid profile is 550 rupees.') }));
  const c = await relayClient(t.port);
  c.send(setupMsg());
  c.send({ type: 'prompt', voicePrompt: 'What is in the full body checkup?', last: true });
  await c.waitFor((m) => m.type === 'text' && /blood/.test(m.token));
  c.send({ type: 'interrupt', utteranceUntilInterrupt: 'Our Senior Citizen Full Body Checkup covers', durationUntilInterruptMs: 900 });
  c.send({ type: 'prompt', voicePrompt: 'Just the thyroid price please.', last: true });
  await c.waitFor((m) => m.type === 'text' && /550/.test(m.token));
  await c.waitFor((m) => m.type === 'text' && m.last);
  assert.equal(c.received.some((m) => m.type === 'text' && /2,999/.test(m.token)), false, 'stopped before the rest of the long answer');
  const msgs = t.mock.requests[1].messages;
  const heard = msgs.filter((m) => m.role === 'assistant').at(-1);
  assert.equal(heard.content, 'Our Senior Citizen Full Body Checkup covers');
  assert.equal(msgs.at(-1).content, 'Just the thyroid price please.');
  c.ws.close();
  await t.stop();
});

test('keypad 2 switches Twilio speech and transcription to Hindi', async () => {
  const t = await start(() => ({ chunks: text('नमस्ते! बताइए, कौन सा टेस्ट करवाना है?') }));
  const c = await relayClient(t.port);
  c.send(setupMsg());
  c.send({ type: 'dtmf', digit: '2' });
  const lang = await c.waitFor((m) => m.type === 'language');
  assert.deepEqual(lang, { type: 'language', ttsLanguage: 'hi-IN', transcriptionLanguage: 'hi-IN' });
  await c.waitFor((m) => m.type === 'text' && m.last);
  assert.match(t.mock.requests[0].messages[0].content, /Current language: hindi/);
  c.ws.close();
  await t.stop();
});

test('transfer to a human ends the session with handoff data', async () => {
  const steps = [
    { chunks: [toolCall('transfer_to_human', { reason: 'billing dispute', summary: 'Caller was charged twice for MD48213' })] },
    { chunks: text('Connecting you to our care team now.') },
  ];
  const t = await start((b, n) => steps[n]);
  const c = await relayClient(t.port);
  c.send(setupMsg());
  c.send({ type: 'prompt', voicePrompt: 'I was charged twice, I want to talk to someone.', last: true });
  const end = await c.waitFor((m) => m.type === 'end');
  const data = JSON.parse(end.handoffData);
  assert.equal(data.reasonCode, 'live-agent-handoff');
  assert.equal(data.callSid, 'CA123');
  assert.match(data.summary, /charged twice/);
  const iSpeak = c.received.findIndex((m) => m.type === 'text' && m.last);
  assert.ok(iSpeak >= 0 && iSpeak < c.received.indexOf(end), 'goodbye is spoken before the session ends');
  c.ws.close();
  await t.stop();
});

test('if the language model fails, the caller hears an apology and is handed off', async () => {
  const t = await start(() => ({ status: 500, message: 'upstream down' }));
  const c = await relayClient(t.port);
  c.send(setupMsg());
  c.send({ type: 'prompt', voicePrompt: 'Hello?', last: true });
  const end = await c.waitFor((m) => m.type === 'end');
  assert.match(c.spoken(), /trouble on my side/);
  assert.equal(JSON.parse(end.handoffData).reason, 'assistant_error');
  c.ws.close();
  await t.stop();
});

test('falls back when the provider rejects reasoning_effort, and accepts tool calls without index', async () => {
  const t = await start((body, n) => {
    if (body.reasoning_effort) return { status: 400, message: 'Unknown parameter reasoning_effort' };
    if (n === 1) return { chunks: [{ tool_calls: [{ id: 'g1', type: 'function', function: { name: 'get_booking_status', arguments: '{"booking_id":"MD 48213"}' } }] }] };
    return { chunks: text('Sunita\'s report is ready and was sent by SMS.') };
  });
  const c = await relayClient(t.port);
  c.send(setupMsg());
  c.send({ type: 'prompt', voicePrompt: 'Status of M D 4 8 2 1 3', last: true });
  await c.waitFor((m) => m.type === 'text' && m.last);
  const toolMsg = t.mock.requests.at(-1).messages.find((m) => m.role === 'tool');
  assert.match(toolMsg.content, /report_ready/);
  assert.equal(toolMsg.tool_call_id, 'g1');
  c.ws.close();
  await t.stop();
});

test('TwiML: Conversation Relay with Indian English, Hindi, keypad and callback greeting', async () => {
  const t = await start(() => ({}));
  const r = await fetch(`http://127.0.0.1:${t.port}/twiml?mode=callback`, { method: 'POST' });
  const body = await r.text();
  assert.match(body, /<ConversationRelay url="ws:\/\/127\.0\.0\.1:\d+\/relay"/);
  assert.match(body, /language="en-IN"/);
  assert.match(body, /<Language code="hi-IN" \/>/);
  assert.match(body, /dtmfDetection="true"/);
  assert.match(body, /calling back as you asked/);
  assert.match(body, /<Parameter name="mode" value="callback" \/>/);
  await t.stop();
});

test('connect-action: dials the care team, or promises a callback, or apologises on error', async () => {
  const t = await start(() => ({}), { config: { humanAgentNumber: '+911244567890' } });
  const post = (form) => fetch(`http://127.0.0.1:${t.port}/connect-action`, { method: 'POST', body: new URLSearchParams(form) }).then((r) => r.text());
  const handoff = JSON.stringify({ reasonCode: 'live-agent-handoff', summary: 'x', language: 'english' });
  assert.match(await post({ CallSid: 'CA1', HandoffData: handoff }), /<Dial timeout="25">\+911244567890<\/Dial>/);
  assert.match(await post({ CallSid: 'CA1', ErrorCode: '39001' }), /technical problem/);
  assert.match(await post({ CallSid: 'CA1', HandoffData: JSON.stringify({ reasonCode: 'caller-done' }) }), /<Response><Hangup\/><\/Response>/);
  await t.stop();
  const t2 = await start(() => ({}));
  const r = await fetch(`http://127.0.0.1:${t2.port}/connect-action`, { method: 'POST', body: new URLSearchParams({ HandoffData: JSON.stringify({ reasonCode: 'live-agent-handoff', language: 'hindi' }) }) }).then((x) => x.text());
  assert.match(r, /hi-IN/);
  assert.match(r, /30 मिनट/);
  await t2.stop();
});

test('webhooks reject requests without a valid Twilio signature', async () => {
  const token = 'test_auth_token_123';
  const t = await start(() => ({}), { config: { twilio: { accountSid: '', authToken: token, phoneNumber: '', validateSignature: true }, publicBaseUrl: 'https://asha.example.com' } });
  const url = `http://127.0.0.1:${t.port}/twiml`;
  const bad = await fetch(url, { method: 'POST', body: new URLSearchParams({ CallSid: 'CA1' }) });
  assert.equal(bad.status, 403);
  const sig = twilio.getExpectedTwilioSignature(token, 'https://asha.example.com/twiml', { CallSid: 'CA1' });
  const good = await fetch(url, { method: 'POST', headers: { 'X-Twilio-Signature': sig }, body: new URLSearchParams({ CallSid: 'CA1' }) });
  assert.equal(good.status, 200);
  await t.stop();
});

test('call-me endpoint is locked without Twilio config and passcode', async () => {
  const t = await start(() => ({}));
  const r = await fetch(`http://127.0.0.1:${t.port}/api/call-me`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to: '+14155550123', passcode: 'x' }) });
  assert.equal(r.status, 503);
  const info = await fetch(`http://127.0.0.1:${t.port}/api/info`).then((x) => x.json());
  assert.equal(info.callMeEnabled, false);
  const list = await fetch(`http://127.0.0.1:${t.port}/api/bookings`).then((x) => x.json());
  assert.equal(list.length, 3);
  assert.equal(JSON.stringify(list).includes('+91'), false);
  await t.stop();
});

test('interrupt after the reply finished streaming trims the stored reply', async () => {
  const t = await start((b, n) => (n === 0
    ? { chunks: text('Your Lipid Profile needs a 12 hour fast, so please stop eating by 7:30 PM tonight and drink only water.') }
    : { chunks: text('Yes, plain water is fine.') }));
  const c = await relayClient(t.port);
  c.send(setupMsg());
  c.send({ type: 'prompt', voicePrompt: 'Do I need to fast?', last: true });
  await c.waitFor((m) => m.type === 'text' && m.last);
  c.send({ type: 'interrupt', utteranceUntilInterrupt: 'Your Lipid Profile needs a 12 hour fast', durationUntilInterruptMs: 1800 });
  c.send({ type: 'prompt', voicePrompt: 'Can I drink water?', last: true });
  await c.waitFor((m) => m.type === 'text' && /fine\./.test(m.token));
  assert.match(c.spoken(), /plain water is fine\./);
  const prev = t.mock.requests[1].messages.filter((m) => m.role === 'assistant').at(-1);
  assert.equal(prev.content, 'Your Lipid Profile needs a 12 hour fast');
  c.ws.close();
  await t.stop();
});

test('end_call says goodbye, then ends the session as caller-done', async () => {
  const steps = [{ chunks: [toolCall('end_call', {})] }, { chunks: text('Thank you for calling Medhavi Diagnostics. Take care!') }];
  const t = await start((b, n) => steps[n]);
  const c = await relayClient(t.port);
  c.send(setupMsg());
  c.send({ type: 'prompt', voicePrompt: "That's all, thanks.", last: true });
  const end = await c.waitFor((m) => m.type === 'end');
  assert.equal(JSON.parse(end.handoffData).reasonCode, 'caller-done');
  assert.match(c.spoken(), /Take care/);
  c.send({ type: 'prompt', voicePrompt: 'Hello?', last: true });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(t.mock.requests.length, 2, 'no new model calls after the session ended');
  c.ws.close();
  await t.stop();
});

test('call-me places an outbound call with the callback greeting, with passcode and rate limits', async () => {
  const placed = [];
  const fakeTwilio = { calls: { create: async (p) => { placed.push(p); return { sid: 'CA_out_1' }; } }, messages: { create: async () => ({}) } };
  const mock = await mockLLM(() => ({}));
  const { server } = createApp({
    store: new Store({ now: () => NOW }), llmClient: mock.client, twilioClient: fakeTwilio,
    config: { llm: llmCfg(mock.baseURL), twilio: { accountSid: 'AC1', authToken: '', phoneNumber: '+14155550100' }, demoPasscode: 'asha2027', publicBaseUrl: 'https://asha.example.com', humanAgentNumber: '' },
  });
  await new Promise((r) => server.listen(0, r));
  const url = `http://127.0.0.1:${server.address().port}/api/call-me`;
  const post = (b) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
  assert.equal((await post({ to: '+14155550123', passcode: 'wrong' })).status, 401);
  assert.equal((await post({ to: '98100', passcode: 'asha2027' })).status, 400);
  assert.equal((await post({ to: '+919810000000', passcode: 'asha2027' })).status, 200);
  assert.equal((await post({ to: '+919810000000', passcode: 'asha2027' })).status, 429);
  assert.deepEqual(placed, [{ to: '+919810000000', from: '+14155550100', url: 'https://asha.example.com/twiml?mode=callback' }]);
  const info = await fetch(`http://127.0.0.1:${server.address().port}/api/info`).then((x) => x.json());
  assert.equal(info.callMeEnabled, true);
  await new Promise((r) => server.close(r));
  mock.server.close();
});

test('SMS confirmation is sent after a booking when enabled', async () => {
  const sms = [];
  const fakeTwilio = { calls: { create: async () => ({}) }, messages: { create: async (p) => { sms.push(p); return {}; } } };
  const steps = [
    { chunks: [toolCall('book_home_collection', { patient_name: 'Harpreet Kaur', age: 45, address: 'H-12, Second Floor, Lajpat Nagar 2, New Delhi', pincode: '110024', date: '2026-12-23', slot_start: '08:30', test_codes: ['THYROID'], caller_confirmed: true })] },
    { chunks: text('Booked.') },
  ];
  const mock = await mockLLM((b, n) => steps[n]);
  const { server, store } = createApp({
    store: new Store({ now: () => NOW }), llmClient: mock.client, twilioClient: fakeTwilio,
    config: { llm: llmCfg(mock.baseURL), twilio: { accountSid: 'AC1', authToken: '', phoneNumber: '+14155550100' }, smsEnabled: true, publicBaseUrl: '', humanAgentNumber: '' },
    sessionOptions: { now: () => NOW, endDelayMs: () => 0 },
  });
  await new Promise((r) => server.listen(0, r));
  const c = await relayClient(server.address().port);
  c.send(setupMsg());
  c.send({ type: 'prompt', voicePrompt: 'Yes, confirm.', last: true });
  await c.waitFor((m) => m.type === 'text' && m.last);
  const b = [...store.bookings.values()].find((x) => x.patientName === 'Harpreet Kaur');
  assert.equal(sms.length, 1);
  assert.equal(sms[0].to, '+919811122233');
  assert.match(sms[0].body, new RegExp(`${b.id} confirmed for Wednesday, 23 December, 8:30 AM to 9:30 AM\\. Total Rs 650\\.`));
  assert.match(t2prompt(mock), /SMS confirmation is on its way/);
  c.ws.close();
  await new Promise((r) => server.close(r));
  mock.server.close();
});
function t2prompt(mock) { return mock.requests[0].messages[0].content; }

test('provider extras on tool calls (Gemini thought signatures) are sent back unchanged', async () => {
  const sig = { google: { thought_signature: 'c2lnLTEyMw==' } };
  const t = await start((b, n) => (n === 0
    ? { chunks: [{ tool_calls: [{ index: 0, id: 'g7', type: 'function', function: { name: 'check_pincode', arguments: '{"pincode":"110048"}' }, extra_content: sig }] }] }
    : { chunks: text('Yes, we collect in 110048.') }));
  const c = await relayClient(t.port);
  c.send(setupMsg());
  c.send({ type: 'prompt', voicePrompt: 'Do you come to Greater Kailash, 110048?', last: true });
  await c.waitFor((m) => m.type === 'text' && m.last);
  const asst = t.mock.requests[1].messages.find((m) => m.tool_calls);
  assert.deepEqual(asst.tool_calls[0].extra_content, sig);
  assert.match(t.mock.requests[1].messages.at(-1).content, /New Delhi/);
  c.ws.close();
  await t.stop();
});

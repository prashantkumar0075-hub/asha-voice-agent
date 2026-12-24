const http = require('http');
const path = require('path');
const express = require('express');
const { WebSocketServer } = require('ws');
const twilio = require('twilio');
const config = require('./config');
const { Store } = require('./store');
const { createClient } = require('./llm');
const { CallSession } = require('./session');
const { bus, publish, recent } = require('./events');

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const { GREETING: GREETINGS } = require('./session');

function createApp(opts = {}) {
  const cfg = { ...config, ...opts.config };
  const store = opts.store || new Store();
  const client = opts.llmClient || createClient(cfg.llm);
  const twilioClient = opts.twilioClient || (cfg.twilio.accountSid && cfg.twilio.authToken ? twilio(cfg.twilio.accountSid, cfg.twilio.authToken) : null);
  const sendSms = twilioClient && cfg.twilio.phoneNumber
    ? (to, body) => twilioClient.messages.create({ from: cfg.twilio.phoneNumber, to, body }) : null;

  const app = express();
  app.set('trust proxy', true);
  app.use(express.urlencoded({ extended: false }));
  app.use(express.json());

  const baseUrl = (req) => cfg.publicBaseUrl || `${req.protocol}://${req.get('host')}`;

  // Reject webhooks that are not signed by Twilio (when an auth token is configured).
  const twilioOnly = (req, res, next) => {
    if (!cfg.twilio.authToken || !cfg.twilio.validateSignature) return next();
    const ok = twilio.validateRequest(cfg.twilio.authToken, req.get('X-Twilio-Signature') || '', `${baseUrl(req)}${req.originalUrl}`, req.body || {});
    return ok ? next() : res.status(403).send('Invalid Twilio signature');
  };

  app.get('/healthz', (req, res) => res.json({ ok: true, llmConfigured: !!cfg.llm.apiKey, twilioConfigured: !!twilioClient }));

  app.all('/twiml', twilioOnly, (req, res) => {
    const base = baseUrl(req);
    const wsUrl = `${base.replace(/^http/, 'ws')}/relay`;
    const greeting = req.query.mode === 'callback' ? GREETINGS.callback : GREETINGS.inbound;
    res.type('text/xml').send(`<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect action="${xml(`${base}/connect-action`)}">
    <ConversationRelay url="${xml(wsUrl)}" welcomeGreeting="${xml(greeting)}" language="en-IN" ttsProvider="ElevenLabs" transcriptionProvider="Deepgram" interruptible="any" welcomeGreetingInterruptible="any" dtmfDetection="true">
      <Language code="en-IN" />
      <Language code="hi-IN" />
      <Parameter name="mode" value="${req.query.mode === 'callback' ? 'callback' : 'inbound'}" />
    </ConversationRelay>
  </Connect>
</Response>`);
  });

  // Twilio calls this when the AI session ends: hand off to a person, or hang up.
  app.post('/connect-action', twilioOnly, (req, res) => {
    let data = {};
    try { data = req.body.HandoffData ? JSON.parse(req.body.HandoffData) : {}; } catch { data = {}; }
    const hindi = data.language === 'hindi';
    const say = (t) => `<Say language="${hindi ? 'hi-IN' : 'en-IN'}">${xml(t)}</Say>`;
    let body;
    if (req.body.ErrorCode) {
      publish({ type: 'error', callSid: req.body.CallSid, description: `Session error ${req.body.ErrorCode}` });
      body = say(hindi ? 'माफ़ कीजिए, तकनीकी दिक्कत है। कृपया थोड़ी देर में फिर कॉल करें।' : 'Sorry, we hit a technical problem. Please call again in a few minutes.');
    } else if (data.reasonCode === 'live-agent-handoff' && cfg.humanAgentNumber) {
      body = `${say(hindi ? 'आपको हमारी केयर टीम से जोड़ रहे हैं।' : 'Connecting you to our care team now.')}<Dial timeout="25">${xml(cfg.humanAgentNumber)}</Dial>${say(hindi ? 'केयर टीम अभी व्यस्त है। हम आपको 30 मिनट में कॉल करेंगे।' : 'Our care team is busy. We will call you back within 30 minutes.')}`;
    } else if (data.reasonCode === 'live-agent-handoff') {
      publish({ type: 'callback_requested', callSid: req.body.CallSid, summary: data.summary });
      body = say(hindi ? 'हमारी केयर टीम आपको 30 मिनट में कॉल करेगी। धन्यवाद!' : 'Our care team will call you back within 30 minutes. Thank you!');
    } else {
      body = '';
    }
    res.type('text/xml').send(`<?xml version="1.0" encoding="UTF-8"?><Response>${body}<Hangup/></Response>`);
  });

  // Judges and the demo: "call me" triggers an outbound call from the agent.
  const recentCalls = new Map(); // number -> last request time (ms)
  const MAX_CALLBACKS_PER_HOUR = 30; // protects Twilio credit
  app.post('/api/call-me', async (req, res) => {
    if (!twilioClient || !cfg.twilio.phoneNumber) return res.status(503).json({ error: 'Calling is not configured on this server.' });
    if (!cfg.demoPasscode || req.body.passcode !== cfg.demoPasscode) return res.status(401).json({ error: 'Wrong passcode.' });
    const to = String(req.body.to || '').replace(/[^\d+]/g, '');
    if (!/^\+\d{8,15}$/.test(to)) return res.status(400).json({ error: 'Enter the number in international format, for example +14155550123 or +919000000000.' });
    const nowMs = Date.now();
    for (const [n, t] of recentCalls) if (nowMs - t > 3600000) recentCalls.delete(n);
    if (nowMs - (recentCalls.get(to) || 0) < 120000) return res.status(429).json({ error: 'Please wait two minutes before requesting another call.' });
    if (recentCalls.size >= MAX_CALLBACKS_PER_HOUR) return res.status(429).json({ error: 'Too many callback requests this hour. Please call the number instead.' });
    recentCalls.set(to, nowMs);
    try {
      const call = await twilioClient.calls.create({ to, from: cfg.twilio.phoneNumber, url: `${baseUrl(req)}/twiml?mode=callback` });
      publish({ type: 'callback_started', callSid: call.sid, to: `xxxxxx${to.slice(-4)}` });
      res.json({ ok: true });
    } catch (e) {
      res.status(502).json({ error: `Twilio could not place the call: ${e.message}` });
    }
  });

  app.get('/api/bookings', (req, res) => res.json(store.list().map((b) => ({ ...store.publicView(b), city: b.city, pincode: b.pincode }))));
  app.get('/api/info', (req, res) => res.json({ phoneNumber: cfg.twilio.phoneNumber || null, callMeEnabled: !!(twilioClient && cfg.twilio.phoneNumber && cfg.demoPasscode) }));

  app.get('/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    for (const e of recent.slice(-50)) res.write(`data: ${JSON.stringify(e)}\n\n`);
    const on = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    bus.on('event', on);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => { bus.off('event', on); clearInterval(ping); });
  });

  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.get('/', (req, res) => res.redirect('/dashboard.html'));

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/relay' });
  wss.on('connection', (ws) => {
    const session = new CallSession(ws, { store, client, llm: cfg.llm, smsEnabled: cfg.smsEnabled && !!sendSms, sendSms, ...(opts.sessionOptions || {}) });
    ws.on('message', (data) => session.handle(data.toString()).catch((e) => console.error('session error', e)));
    ws.on('close', () => session.close());
  });

  return { app, server, store };
}

if (require.main === module) {
  const { server } = createApp();
  server.listen(config.port, () => console.log(`SampleSathi listening on :${config.port}`));
}

module.exports = { createApp };

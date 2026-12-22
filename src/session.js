// One live phone call over a Conversation Relay WebSocket.
const { streamTurn } = require('./llm');
const { TOOLS, runTool } = require('./tools');
const { systemPrompt } = require('./prompt');
const { publish } = require('./events');

const GREETING = {
  inbound: "Namaste! Thank you for calling Medhavi Diagnostics home collection. I'm Asha. Hindi ke liye 2 dabaiye. How can I help you today?",
  callback: 'Namaste! This is Asha from Medhavi Diagnostics, calling back as you asked. Hindi ke liye 2 dabaiye. Would you like to book a home blood test, or check a booking?',
};
const LANG = { english: 'en-IN', hindi: 'hi-IN' };
const maskPhone = (p) => (p ? `xxxxxx${String(p).replace(/\D/g, '').slice(-4)}` : 'unknown');
// Rough time Twilio needs to finish speaking `text` before we hang up or hand off.
const speechMs = (text) => Math.min(9000, 800 + (text || '').length * 70);

class CallSession {
  constructor(ws, { store, client, llm, smsEnabled = false, sendSms, now = () => new Date(), endDelayMs = speechMs }) {
    this.ws = ws;
    this.store = store;
    this.client = client;
    this.llm = llm;
    this.smsEnabled = smsEnabled;
    this.sendSms = sendSms;
    this.now = now;
    this.endDelayMs = endDelayMs;
    this.language = 'english';
    this.messages = [];
    this.turn = Promise.resolve();
    this.controller = null;
    this.pendingEnd = null;
    this.ended = false;
  }

  send(msg) {
    if (this.ws.readyState === 1) this.ws.send(JSON.stringify(msg));
  }

  speak(text, last = true) {
    this.send({ type: 'text', token: text, last });
  }

  refreshSystemPrompt() {
    const content = systemPrompt({ now: this.now(), callerPhone: this.callerPhone, language: this.language, smsEnabled: this.smsEnabled, greeting: this.greeting });
    if (this.messages[0]?.role === 'system') this.messages[0].content = content;
    else this.messages.unshift({ role: 'system', content });
  }

  async handle(raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    switch (msg.type) {
      case 'setup':
        this.callSid = msg.callSid;
        this.callerPhone = msg.from;
        this.direction = msg.direction;
        this.greeting = GREETING[msg.customParameters?.mode === 'callback' ? 'callback' : 'inbound'];
        this.refreshSystemPrompt();
        publish({ type: 'call_started', callSid: this.callSid, from: maskPhone(msg.from), direction: msg.direction });
        break;
      case 'prompt':
        if (msg.last === false || !msg.voicePrompt?.trim()) return;
        publish({ type: 'transcript', callSid: this.callSid, role: 'caller', text: msg.voicePrompt, lang: msg.lang });
        await this.respondTo(msg.voicePrompt);
        break;
      case 'interrupt':
        publish({ type: 'interrupt', callSid: this.callSid, heard: msg.utteranceUntilInterrupt });
        this.onInterrupt(msg.utteranceUntilInterrupt || '');
        break;
      case 'dtmf':
        publish({ type: 'dtmf', callSid: this.callSid, digit: msg.digit });
        if (msg.digit === '2') await this.respondTo('(The caller pressed 2 to continue in Hindi.)', { system: true, switchTo: 'hindi' });
        else if (msg.digit === '1') await this.respondTo('(The caller pressed 1 to continue in English.)', { system: true, switchTo: 'english' });
        else if (msg.digit === '0') await this.respondTo('(The caller pressed 0 to speak to a person.)', { system: true });
        break;
      case 'error':
        publish({ type: 'error', callSid: this.callSid, description: msg.description });
        break;
      default:
        break;
    }
  }

  async respondTo(text, { system = false, switchTo } = {}) {
    if (this.ended) return;
    this.controller?.abort();
    await this.turn.catch(() => {});
    if (switchTo) this.switchLanguage(switchTo);
    const prev = this.messages.at(-1);
    if (prev?.role === 'user') prev.content = `${prev.content} ${text}`; // keep user/assistant turns alternating
    else this.messages.push({ role: 'user', content: text });
    const controller = new AbortController();
    this.controller = controller;
    this.turn = this.runTurn(controller, system);
    return this.turn;
  }

  async runTurn(controller) {
    let said = '';
    try {
      const { aborted } = await streamTurn({
        client: this.client, llm: this.llm, messages: this.messages, tools: TOOLS, signal: controller.signal,
        runTool: (name, args) => runTool(name, args, { store: this.store, callerPhone: this.callerPhone, session: this }),
        onText: (t) => { said += t; this.speak(t, false); },
        onToolCall: (name, args, result) => publish({ type: 'tool', callSid: this.callSid, name, args: redact(args), ok: !result?.error, error: result?.error }),
      });
      if (aborted) {
        if (said && this.heardOnInterrupt !== undefined) this.messages.push({ role: 'assistant', content: this.heardOnInterrupt || '(interrupted)' });
        return;
      }
      this.speak('', true);
      publish({ type: 'transcript', callSid: this.callSid, role: 'agent', text: said });
      if (this.pendingEnd) this.finish(said);
    } catch (err) {
      if (controller.signal.aborted) return;
      console.error('LLM turn failed:', err?.status || '', err?.message);
      publish({ type: 'error', callSid: this.callSid, description: 'Language model unavailable' });
      const sorry = this.language === 'hindi'
        ? 'माफ़ कीजिए, मुझे अभी दिक्कत आ रही है। मैं आपको हमारी केयर टीम से जोड़ रही हूँ।'
        : "Sorry, I'm having trouble on my side. Let me connect you to our care team.";
      this.speak(sorry, true);
      this.requestHandoff({ reason: 'assistant_error', summary: 'The voice assistant could not reach its language model.' });
      this.finish(sorry);
    } finally {
      if (this.controller === controller) this.controller = null;
      this.heardOnInterrupt = undefined;
    }
  }

  onInterrupt(heard) {
    if (this.controller) {
      this.heardOnInterrupt = heard;
      this.controller.abort();
      return;
    }
    // The reply already finished streaming; keep only what the caller actually heard.
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i];
      if (m.role === 'assistant' && typeof m.content === 'string' && m.content) {
        const at = heard ? m.content.indexOf(heard) : -1;
        m.content = at >= 0 ? m.content.slice(0, at + heard.length) : (heard || m.content);
        break;
      }
    }
  }

  switchLanguage(language) {
    if (!LANG[language] || language === this.language) return;
    this.language = language;
    this.send({ type: 'language', ttsLanguage: LANG[language], transcriptionLanguage: LANG[language] });
    this.refreshSystemPrompt();
    publish({ type: 'language', callSid: this.callSid, language });
  }

  requestHandoff({ reason, summary }) {
    this.pendingEnd = { reasonCode: 'live-agent-handoff', reason, summary, language: this.language };
    publish({ type: 'handoff', callSid: this.callSid, reason, summary });
  }

  requestEnd() {
    if (!this.pendingEnd) this.pendingEnd = { reasonCode: 'caller-done', language: this.language };
  }

  finish(lastSpoken) {
    if (this.ended || !this.pendingEnd) return;
    this.ended = true;
    const handoffData = JSON.stringify({ ...this.pendingEnd, callSid: this.callSid });
    setTimeout(() => this.send({ type: 'end', handoffData }), this.endDelayMs(lastSpoken));
  }

  onBooked(booking) {
    publish({ type: 'booking', callSid: this.callSid, booking: this.store.publicView(booking), city: booking.city });
    if (this.smsEnabled && this.sendSms && this.callerPhone) {
      const body = `Medhavi Diagnostics: Home collection ${booking.id} confirmed for ${this.store.publicView(booking).spokenDate}, ${this.store.publicView(booking).slot}. Total Rs ${booking.total}.${booking.fastingHours ? ` Please fast ${booking.fastingHours} hrs before.` : ''}`;
      this.sendSms(this.callerPhone, body).catch((e) => console.error('SMS failed:', e.message));
    }
  }

  close() {
    this.controller?.abort();
    publish({ type: 'call_ended', callSid: this.callSid });
  }
}

function redact(args) {
  const out = { ...args };
  if (out.address) out.address = `${String(out.address).slice(0, 12)}…`;
  return out;
}

module.exports = { CallSession, speechMs, GREETING };

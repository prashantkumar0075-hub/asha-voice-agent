# Asha: book a home blood test with one phone call

**Asha** is a real-time voice agent that answers the phone for a home blood-sample collection lab. A caller says what the doctor asked for, in English or Hindi, and Asha finds the right tests, prices them, checks the pincode, offers open slots, books the visit and tells the caller exactly when to stop eating. It also gives booking status, moves or cancels visits, and hands the call to a person when it should.

Built for the **Twilio Voice AI Hackathon, Track 1: The Voice AI Agent**, on **Twilio Conversation Relay**.

> Medhavi Diagnostics is a fictional lab created for this demo. Tests, prices and slots are realistic demo data for Gurugram and South Delhi, India.

## Why this matters

In India, a parent's routine blood work usually means a child booking it in an app on their behalf. Many people over 60 are more comfortable on a phone call than in an app, and lab call centres are busiest exactly when fasting tests are booked: late evening, for the next morning. Asha answers every call at once, in the caller's language, and gets the details that make or break a home visit right: the pincode, the slot, and the fasting rule.

## Try it

| | |
|---|---|
| Call Asha | `+1 XXX XXX XXXX` (added at submission) |
| Have Asha call you | open the dashboard, enter your number and the passcode from the testing instructions |
| Live dashboard | `https://<deployment>/` shows each call's transcript, tool calls and new bookings as they happen |

Things to say:

1. "I need a fasting sugar and cholesterol test for my mother. She's 67." Asha applies the 10% senior discount, shows only morning slots because the tests need fasting, and tells you the last time your mother can eat.
2. "What's the status of booking M D 4 8 2 1 3?" A seeded booking whose report is ready.
3. Press **2**, or say "Hindi mein baat kijiye". Speech recognition and the voice switch to Hindi mid-call.
4. Interrupt Asha mid-sentence. She stops at once and answers the new question.
5. "I was charged twice, I want to talk to someone." Asha hands the call to the care team with a one-line summary.

Seeded bookings for testing: `MD48213` (Sunita, report ready), `MD48207` (Rakesh, scheduled for tomorrow, can be moved or cancelled with the name "Rakesh"), `MD48199` (Ananya, sample collected).

## How it uses Twilio

```mermaid
sequenceDiagram
    participant Caller
    participant Twilio as Twilio Voice + Conversation Relay
    participant App as Asha server (Node.js)
    participant LLM as Gemini 2.5 Flash
    Caller->>Twilio: Calls the number (or presses "Call me")
    Twilio->>App: POST /twiml
    App-->>Twilio: <Connect><ConversationRelay> en-IN + hi-IN, keypad on
    Twilio->>Caller: Welcome greeting (ElevenLabs voice)
    Caller->>Twilio: Speech
    Twilio->>App: WebSocket "prompt" (Deepgram transcript)
    App->>LLM: Chat + tools, streaming
    LLM-->>App: Tokens and tool calls
    App->>App: Run tools (tests, slots, booking)
    App-->>Twilio: "text" tokens, streamed as they arrive
    Twilio->>Caller: Speech
    Caller-->>Twilio: Interrupts / presses 2
    Twilio->>App: "interrupt" / "dtmf"
    App-->>Twilio: Stop, or "language" switch to hi-IN
    App-->>Twilio: "end" with handoffData
    Twilio->>App: POST /connect-action
    App-->>Twilio: <Dial> care team, or callback promise
```

- **Conversation Relay** handles speech-to-text (Deepgram `nova-3-general`), text-to-speech (ElevenLabs), turn-taking and barge-in. Asha's server only exchanges text over a WebSocket.
- **Streaming**: every LLM token is forwarded to Twilio as it arrives, so the caller hears the first words while the rest is still being generated. Before a tool call the model says a short filler such as "One moment, let me check."
- **Interruptions**: on an `interrupt` message the in-flight LLM request is aborted and the conversation history is trimmed to what the caller actually heard (`utteranceUntilInterrupt`), so the model never assumes the caller heard a price they talked over.
- **Bilingual**: `<Language code="en-IN">` and `<Language code="hi-IN">` are declared in TwiML. Pressing 2, or asking for Hindi, sends a `language` message that switches both recognition and voice mid-call. The model then replies in Hindi.
- **Keypad**: `dtmfDetection` is on. 1 is English, 2 is Hindi, 0 is a person.
- **Human handoff**: the `end` message carries `handoffData` (reason and summary). Twilio posts it to the `<Connect action>` URL, which dials the care team or, out of hours, promises a callback.
- **Outbound calls**: the dashboard's "Call me" button uses the Twilio REST API to place a call with a callback greeting.
- **Security**: webhook requests are checked against `X-Twilio-Signature`. "Call me" needs a passcode and is rate-limited per number.
- **Optional SMS**: with `SMS_CONFIRMATIONS=true` the booking is confirmed by SMS through Twilio Messaging.

## What Asha can do

| Tool | What it does |
|---|---|
| `search_tests` | Maps everyday words ("sugar", "cholesterol", "full body") to 11 tests and packages |
| `get_quote` | Prices tests with the 10% senior discount (60+), free collection above ₹999, and package de-duplication |
| `check_pincode` | Checks 12 served pincodes in Gurugram and South Delhi |
| `get_available_slots` | One-hour windows over the next 7 days; fasting tests only before 10:30 AM, shorter Sundays, 90-minute lead time, 3 visits per slot per pincode |
| `book_home_collection` | Books only after the caller confirms a read-back, then returns the ID and the exact "stop eating after" time |
| `get_booking_status`, `find_my_bookings` | Status by booking ID or by the caller's own number, never test results |
| `reschedule_booking`, `cancel_booking` | Need the booking ID and the patient's first name |
| `switch_language`, `transfer_to_human`, `end_call` | Call control |

Guardrails in the prompt and the code: Asha never reads or interprets results, sends emergencies to 112, never invents prices or slots, reads numbers back digit by digit, and keeps addresses and phone numbers out of the dashboard.

## Run it

Requirements: Node.js 20+, a Twilio account with Conversation Relay (an upgraded account), a phone number, and a Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey). Any OpenAI-compatible model works through `LLM_BASE_URL` and `LLM_MODEL`.

```bash
npm install
cp .env.example .env   # fill in the values
npm start              # listens on :8080
ngrok http 8080        # for local testing; set PUBLIC_BASE_URL to the ngrok https URL
```

In the Twilio Console, set the phone number's **A call comes in** webhook to `POST https://<your-host>/twiml`.

### Deploy to Google Cloud Run

```bash
gcloud run deploy asha-voice --source . --region us-central1 --allow-unauthenticated \
  --timeout 3600 --max-instances 1 --min-instances 0 \
  --set-env-vars LLM_API_KEY=...,TWILIO_ACCOUNT_SID=...,TWILIO_AUTH_TOKEN=...,TWILIO_PHONE_NUMBER=+1...,DEMO_PASSCODE=...
gcloud run services update asha-voice --region us-central1 --update-env-vars PUBLIC_BASE_URL=https://<service-url>
```

`--timeout 3600` keeps WebSocket calls open; `--max-instances 1` keeps the dashboard and calls on the same in-memory store; `--min-instances 0` stays within the free tier (the first call after a quiet spell takes a few extra seconds to connect).

## Tests

```bash
npm test
```

25 tests cover the booking rules and full simulated calls against a fake Conversation Relay client and a fake streaming LLM: a complete booking, refusal without confirmation, interruption trimming, the Hindi switch, human handoff, LLM outage fallback, provider quirks (no `reasoning_effort`, tool calls without `index`), TwiML, the handoff webhook, signature checks, "Call me" passcode and rate limits, SMS confirmation, Gemini thought-signature pass-through, and seeded demo data that stays current on a long-running server.

## Project layout

```
src/server.js      HTTP routes, TwiML, handoff webhook, "Call me", WebSocket server
src/session.js     One call: Conversation Relay messages, interruptions, language, handoff
src/llm.js         Streaming chat with tool calls (OpenAI-compatible; Gemini by default)
src/tools.js       Tool schemas and handlers
src/prompt.js      Asha's system prompt
src/store.js       Tests, pricing, slots, bookings (in-memory, seeded relative to today)
src/data/catalog.js Demo catalogue, pincodes and slot rules
public/dashboard.html Live operations dashboard
test/              node:test suites
```

## License

MIT. See [LICENSE](LICENSE).

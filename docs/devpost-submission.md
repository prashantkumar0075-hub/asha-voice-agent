# Devpost submission text (Twilio Voice AI Hackathon)

**Project name:** Asha: book a home blood test with one phone call

**Track:** Track 1, The Voice AI Agent

**Elevator pitch (under 200 characters):**
A bilingual phone agent on Twilio Conversation Relay that books home blood tests, gets fasting rules right, and switches to Hindi mid-call for parents who'd rather talk than tap.

## Inspiration
In Indian cities, an older parent's routine blood work is often booked by a son or daughter in an app on their behalf. Home sample collection is everywhere, but booking it assumes an app, an account and English. Lab phone lines are busiest in the evening, when people book fasting tests for the next morning, and that is exactly when callers wait on hold. I wanted the phone itself to be the app.

## What it does
Asha answers the phone for Medhavi Diagnostics (a fictional home-collection lab in Gurugram and South Delhi). In one natural call she:
- turns "sugar and cholesterol test for my mother" into the right tests and prices them, with the 10% senior-citizen discount,
- checks the pincode and offers only slots that work: fasting tests get morning slots only, same-day visits need 90 minutes' notice, and each slot has limited capacity,
- reads the booking back, books only after a clear yes, says the booking ID digit by digit, and gives the exact "stop eating after 7:30 PM" time,
- gives booking status (never results), and moves or cancels a visit after checking the patient's name,
- switches to Hindi when the caller presses 2 or just asks, changing both speech recognition and voice mid-call,
- hands off to a person with a one-line summary for complaints, billing or report questions, and sends emergencies to 112.

A live dashboard shows every call's transcript, tool calls and new bookings in real time, and a "Call me" button lets anyone have Asha call them.

## How we built it
- **Twilio Conversation Relay** for speech-to-text (Deepgram nova-3), text-to-speech (ElevenLabs), turn-taking and barge-in, with `en-IN` and `hi-IN` language blocks, keypad detection, a custom parameter for inbound versus callback greetings, and a `<Connect action>` handoff.
- **Node.js** (Express + ws) WebSocket server that streams every LLM token straight to Twilio for low latency.
- **Gemini 2.5 Flash** through its OpenAI-compatible API, with thinking turned off for speed and 12 function-calling tools. Any OpenAI-compatible model can be swapped in.
- **Twilio REST API** for outbound "Call me" calls and optional SMS confirmations; webhook requests are verified with `X-Twilio-Signature`.
- Booking rules live in code, not in the prompt: the model can only quote prices, slots and IDs that tools return.

## Challenges we ran into
- **Interruptions**: when a caller talks over Asha, the model must not assume they heard the rest. We abort the in-flight LLM stream and trim history to Twilio's `utteranceUntilInterrupt`.
- **Getting numbers right by voice**: pincodes and booking IDs are read back digit by digit, and IDs use only two letters plus digits.
- **Fasting logic**: the slot list and the "stop eating" time are computed from the tests chosen, so a 12-hour fast never gets an evening slot.
- **Hanging up gracefully**: the goodbye has to finish speaking before the session ends and the handoff starts.

## Accomplishments that we're proud of
- A complete booking in one short call, with a mid-call switch to Hindi.
- 25 automated tests that simulate complete calls against a fake Conversation Relay client and a fake streaming LLM, including interruption, LLM outage and handoff.
- Safety by design: no medical advice, no results read out, emergencies sent to 112, addresses and phone numbers kept off the dashboard.

## What we learned
Conversation Relay removes the audio plumbing, so the real work is conversation design: one question per turn, short sentences, read-backs, and tools that refuse to book without a yes.

## What's next for Asha
Real lab scheduling and phlebotomist routing, WhatsApp report delivery, more Indian languages (Tamil, Bengali, Marathi), and reminder calls the evening before a fasting test.

## Built with
twilio, conversation-relay, twilio-voice, node.js, express, websockets, gemini, elevenlabs, deepgram, google-cloud-run

## Testing instructions for judges
- Call **+1 XXX XXX XXXX** (any time until 16 Feb 2027), or open **https://<deployment>/**, enter your number and passcode **<passcode>**, and press **Call me**.
- Try: "I need a fasting sugar and cholesterol test for my mother, she's 67, pincode 1 2 2 0 0 2."
- Try: "What's the status of booking M D 4 8 2 1 3?" Press 2 for Hindi. Interrupt Asha mid-sentence. Ask for a person.
- Code: https://github.com/<repo> (MIT license).

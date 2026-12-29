# CivicVoice HK — Elderly Building-Safety Voice AI Hotline

> **Twilio Voice AI Hackathon (Track 1: The Voice AI Agent — US$30,000 Cash Pool · Deadline `2027-01-25`)**
> **Built by**: Pak Wai Cheung (BSc Building & Real Estate Surveying Yr 3, PolyU Hong Kong)

Hong Kong has **>28,000 aging residential buildings (30+ years)** where hundreds of thousands of elderly residents live alone and cannot navigate complex government web forms when facing concrete spalling, ceiling water seepage, blocked fire exits, or gas leaks.

**CivicVoice HK** lets any resident pick up a normal landline or phone, speak naturally in **Cantonese (`yue-Hant-HK`)** or **English**, and receive instant, compassionate triage powered by **Twilio ConversationRelay (`<ConversationRelay>`)** — automatically classifying defects under Hong Kong statutory ordinances (`Cap. 123 MBIS`, `Cap. 344`, `Cap. 572`, `Cap. 618`), generating tamper-evident **SHA-256 voice receipts**, and enforcing a **zero-hallucination hard 999 emergency escalation gate** for gas leaks, fires, or falling concrete.

## Quick Start (Zero External Dependencies — Node 20+)

```bash
# Run automated unit, TwiML XML, and real RFC 6455 WebSocket ConversationRelay tests
npm test

# Launch local Twilio ConversationRelay server + Live Browser Phone Simulator
npm start
# Open http://localhost:3288
```

## Connect a Real Live Twilio Phone Number in 60 Seconds
1. Expose local port `3288` via `cloudflared tunnel --url http://localhost:3288` (or `ngrok http 3288`).
2. In Twilio Console → Phone Numbers → Voice Webhook → set **A CALL COMES IN** to `https://<your-tunnel>/twiml` (`HTTP POST`).
3. Dial your Twilio number — Twilio connects directly to `wss://<your-tunnel>/ws` using `<ConversationRelay>` with Cantonese/English speech-to-text, barge-in (`interrupt`), and DTMF `9` emergency override!
4. Optional outbound trigger: set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`, and `PUBLIC_BASE_URL`, then POST `/api/outbound-call`.

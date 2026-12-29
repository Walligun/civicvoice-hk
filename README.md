# CivicVoice HK v2.0 — Elderly Building-Safety Voice AI & Statutory Dispatch

![CivicVoice HK — Elderly Building-Safety Voice AI Hero](assets/civicvoice_nb3_hero_2.jpg)

> **Twilio Voice AI Hackathon (Track 1: The Voice AI Agent — US$30,000 Cash Pool · Deadline `2027-01-25`)**
> **Built by**: Pak Wai Cheung (BSc Building & Real Estate Surveying Yr 3, PolyU Hong Kong)

Hong Kong has **>28,000 aging residential buildings (30+ years)** where hundreds of thousands of elderly residents live alone and cannot navigate complex government or property-management web forms when facing concrete spalling, ceiling water seepage, blocked fire exits, or gas leaks.

**CivicVoice HK v2.0** lets any resident pick up a normal phone, speak naturally across **multi-turn Cantonese (`yue-Hant-HK`) and English conversations**, and receive instant triage powered by **Twilio `<ConversationRelay>`** — complete with **multi-turn missing-address slot-filling**, **barge-in interruption handling**, **zero-hallucination `<5ms` 999 emergency escalation**, **vetted Hong Kong district contractor auto-dispatch with Enterprise ROI math**, a **tamper-evident SHA-256 hash-chained audit ledger**, and **1-click Official Bilingual Cap. 123 / Cap. 344 Statutory Inspection Notices**.

## What's New in v2.0 (Enterprise Property-Management Edition)

1. **Multi-Turn Conversation Finite State Machine (`src/conversation-fsm.mjs`)**:
   - Per-`callSid` stateful session (`GREETING → DEFECT_INTAKE → LOCATION_CLARIFY → DISPATCH_CONFIRMED`) with an instant interruptible jump to `EMERGENCY_999` on **any** turn (carrying forward any already-collected district/unit!).
   - Supports mid-call **Cantonese ↔ English language switching**, gentle follow-up slot-filling that updates the active ticket cleanly in-place, and real Twilio `<ConversationRelay>` **`interrupt` barge-in telemetry**.
2. **Contractor Auto-Dispatch + Cryptographic Hash-Chained Audit Ledger (`src/dispatch-engine.mjs`)**:
   - Matches every ticket (`Cap. 123 MBIS`, `Cap. 344 Seepage`, `Cap. 572 Fire Safety`, `Cap. 618 Lift/Handrail`) to vetted Hong Kong district engineering crews (`Sham Shui Po`, `Mong Kok`, `Wan Chai`, `Hung Hom`, `Kwun Tong`) with license numbers, ETAs, estimated works cost (HK$), and **Enterprise Property-Mgmt ROI savings** (automated hotline handle-time + avoided emergency callout/litigation risk).
   - Links every intake, slot clarification, barge-in, and dispatch into a **SHA-256 hash-chained ledger** (`prevHash → SHA-256 → entryHash`) verifiable live via `GET /api/ledger/verify`.
3. **1-Click Official Bilingual Statutory Notice Exporter (`GET /api/tickets/:id/notice`)**:
   - Generates print/PDF-ready **Traditional Chinese + English Buildings Ordinance (Cap. 123 / Cap. 344) Incident Dispatch & Voice Audit Notices** (strictly XSS-escaped) for Incorporated Owners and Registered Inspectors.
4. **Live Native-WebSocket Mission-Control UI (`public/index.html`)**:
   - Connects over a **real browser `WebSocket` (`ws://.../ws`)** exchanging masked RFC 6455 Twilio `<ConversationRelay>` wire frames (`setup`, `prompt`, `dtmf`, `interrupt` → `text`) with automatic HTTP fallback, Enterprise ROI KPI strip, live FSM state indicator, barge-in simulator, Web Audio DTMF keypad, and Hong Kong 18-district safety map.

## Quick Start (Zero External Dependencies — Pure Node 20+ ESM)

```bash
# Run all 13 automated FSM, RFC 6455 masked WebSocket, ROI, hash-chain, XSS & DoS security tests (<300ms)
npm test

# Launch local Twilio ConversationRelay server + Live WebSocket Mission-Control UI
npm start
# Open http://localhost:3288
```

## Connect a Real Live Twilio Phone Number in 60 Seconds
1. Expose local port `3288` via `cloudflared tunnel --url http://localhost:3288` (or `ngrok http 3288`).
2. In Twilio Console → Phone Numbers → Voice Webhook → set **A CALL COMES IN** to `https://<your-tunnel>/twiml` (`HTTP POST`).
3. Dial your Twilio number — Twilio connects directly to `wss://<your-tunnel>/ws` using `<ConversationRelay>` with Cantonese/English speech-to-text, multi-turn slot-filling, barge-in (`interrupt`), and DTMF `9` emergency override!
4. Optional outbound PSTN trigger: set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`, and `PUBLIC_BASE_URL`, then POST `/api/outbound-call`.

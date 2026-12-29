# CivicVoice HK v3.0 — Elderly Building-Safety Voice AI & Statutory Dispatch

![CivicVoice HK — Elderly Building-Safety Voice AI Hero](assets/civicvoice_nb3_hero_2.jpg)

> **Twilio Voice AI Hackathon (Track 1: The Voice AI Agent — US$30,000 Cash Pool · Deadline `2027-01-25`)**
> **Built by**: Pak Wai Cheung (BSc Building & Real Estate Surveying Yr 3, PolyU Hong Kong)

Hong Kong has **>28,000 aging residential buildings (30+ years)** where hundreds of thousands of elderly residents live alone and cannot navigate complex government or property-management web forms when facing concrete spalling, ceiling water seepage, blocked fire exits, or gas leaks.

**CivicVoice HK v3.0** lets any resident pick up a normal phone, speak naturally across **multi-turn Cantonese (`yue-Hant-HK`), English, or Cantonese-English code-switched conversations**, and receive instant triage powered by **Twilio `<ConversationRelay>`** — secured by **official Twilio HMAC-SHA1 webhook signature verification**, **spoken Chinese floor & colloquial elderly slang NLP**, **Bilingual Resident & Property-Manager SMS/WhatsApp dispatch receipts**, a **live Estate-Risk & Cap. 123 MBIS Watchdog**, **zero-hallucination `<5ms` 999 emergency escalation**, a **tamper-evident SHA-256 hash-chained audit ledger**, **OWASP formula-injection-safe RFC-4180 CSV compliance exports**, and **1-click Official Bilingual Cap. 123 / Cap. 344 Statutory Inspection Notices**.

## What's New in v3.0 (Production Security, Code-Switch NLP & Compliance Edition)

1. **Official Twilio HMAC-SHA1 Webhook Signature Verification (`src/twilio-security.mjs`)**:
   - Implements Twilio's exact webhook signing specification (`fullUrl + sortedPOSTParamKeyValues` -> Base64 HMAC-SHA1) with constant-time `crypto.timingSafeEqual` verification on `POST`/`GET /twiml`.
   - Automatically enforces **HTTP 403 rejection** on missing or tampered `X-Twilio-Signature` headers whenever `TWILIO_AUTH_TOKEN` is set, while reporting live `signatureVerificationMode` (`enforced_hmac_sha1` vs `demo_bypass_no_auth_token`) on `GET /health` and in the Mission-Control UI header pill.
2. **Hong Kong Elderly Cantonese-English Code-Switch NLP & Spoken Floor Parser (`src/cantonese-nlp.mjs`)**:
   - Normalizes authentic spoken Chinese floor/flat numbers before HK counters (`六樓B室` → `6樓B室`, `十二樓三號` → `12樓3號`, `廿五樓A室` → `25樓A室`, `三零四室` → `304室`, `天台`/`平台`/`閣樓`/`地下大堂`).
   - Understands colloquial Hong Kong elderly slang (`石屎爆開`, `水喉爆裂`, `𨋢困人`, `火燭濃煙`, `跳掣漏電`, `防煙門閂唔埋`) and real mixed code-switching (`深水埗 6/F B 室 ceiling water seepage 見到 rusty rebar`) with deterministic disambiguation.
3. **Bilingual Resident & Property-Manager SMS/WhatsApp Dispatch Receipts (`POST /api/tickets/:id/send-sms`)**:
   - Every confirmed dispatch and 999 escalation automatically attaches a **Traditional Chinese + English SMS/WhatsApp confirmation receipt** carrying Ticket ID, Registered Contractor License, ETA, Statutory Ordinance reference (`Cap. 123`/`344`/`572`/`618`), and 16-char SHA-256 hash-chain receipt prefix (with dry-run preview & optional live Twilio REST Messaging API delivery).
4. **Enterprise Estate-Risk & Cap. 123 MBIS Watchdog (`src/analytics-engine.mjs`, `GET /api/analytics/estate-risk`)**:
   - Aggregates live district defect clusters into 0–100 risk scores, flags repeat-defect / spalling / 999 hotspots for mandatory **Cap. 123 MBIS Registered Inspector** action, and projects **50-estate annualized property-management cost avoidance** (`10,800 calls/yr`, hotline hours saved + avoided litigation/escalation costs).
5. **RFC-4180 Formula-Injection-Safe CSV Audit Ledger Exporter (`GET /api/ledger/export.csv`)**:
   - 1-click export of the entire SHA-256 hash-chained audit ledger (`block_index`, `ticket_id`, `statutory_ref`, `contractor_license`, `sms_receipt_id`, `transcript`, `prev_hash`, `entry_hash`, `chain_verified`) with strict OWASP CSV/DDE formula-injection neutralization (`=`, `+`, `-`, `@`, `\t`, `\r`).
6. **Multi-Turn Conversation FSM, Native RFC 6455 WebSocket & Hardened DoS Guards (`src/conversation-fsm.mjs`, `src/server.mjs`)**:
   - Stateful per-`callSid` FSM (`GREETING → DEFECT_INTAKE → LOCATION_CLARIFY → DISPATCH_CONFIRMED` + instant `<5ms` interruptible jump to `EMERGENCY_999`), masked RFC 6455 WebSocket frames (`setup`, `prompt`, `dtmf`, `interrupt`, `Ping`/`Pong`), HTTP 400/413 (256 KB) & WebSocket 1009 (128 KB) DoS protection, and 1-click XSS-safe Bilingual Cap. 123 / Cap. 344 Statutory Inspection Notices (`GET /api/tickets/:id/notice`).

## Quick Start (Zero External Dependencies — Pure Node 20+ ESM)

```bash
# Run all 18 automated security, HMAC-SHA1, Cantonese-EN code-switch, FSM, SMS, Estate-Risk & CSV injection tests (<400ms)
npm test

# Launch local Twilio ConversationRelay server + Live WebSocket Mission-Control UI
npm start
# Open http://localhost:3288
```

## Connect a Real Live Twilio Phone Number in 60 Seconds
1. Expose local port `3288` via `cloudflared tunnel --url http://localhost:3288` (or `ngrok http 3288`).
2. Set `TWILIO_AUTH_TOKEN` and `PUBLIC_BASE_URL=https://<your-tunnel>` to activate **enforced Twilio HMAC-SHA1 signature verification** on `/twiml`.
3. In Twilio Console → Phone Numbers → Voice Webhook → set **A CALL COMES IN** to `https://<your-tunnel>/twiml` (`HTTP POST`).
4. Dial your Twilio number — Twilio connects directly to `wss://<your-tunnel>/ws` using `<ConversationRelay>` with Cantonese/English speech-to-text, spoken-floor & code-switch NLP, multi-turn slot-filling, barge-in (`interrupt`), bilingual SMS receipts, and DTMF `9` emergency override!
5. Optional live outbound PSTN call & SMS delivery: set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`, and `PUBLIC_BASE_URL`, then call `POST /api/outbound-call` or `POST /api/tickets/:id/send-sms`.

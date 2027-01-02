# CivicVoice HK v4.5 — Elderly Building-Safety Voice AI & Statutory Dispatch

![CivicVoice HK — Elderly Building-Safety Voice AI Hero](assets/civicvoice_nb3_hero_2.jpg)

> **Twilio Voice AI Hackathon (Track 1: The Voice AI Agent — US$30,000 Cash Pool · Deadline `2027-01-25`)**
> **Built by**: Pak Wai Cheung (BSc Building & Real Estate Surveying Yr 3, PolyU Hong Kong)

Hong Kong has **>28,000 aging residential buildings (30+ years)** where hundreds of thousands of elderly residents live alone and cannot navigate complex government or property-management web forms when facing concrete spalling, electrical water seepage, loose typhoon windows, blocked fire exits, or gas leaks.

**CivicVoice HK v4.5** lets any resident pick up a normal phone — or click **接聽長者來電** in the browser — to hear **real Fish Audio Hong Kong Cantonese elder incoming call recordings** driven through a **Web Audio API `AnalyserNode` 60fps live waveform**, synchronized with live **Cantonese-to-English code-switch transcripts**, deterministic **HK Cap. 123 (MBIS §26 & MWIS §30C) / Cap. 344 / 999** triage via `POST /api/triage`, **Real Microphone Live SpeechRecognition (`yue-Hant-HK` / `en-HK`)**, **1-click Printable Buildings Department Cap. 123 Bilingual Emergency Dispatch Reports**, and live **Twilio `<ConversationRelay>`** WebSocket JSON frames.

## What's New in v4.5 (Live Cantonese Voice, Web Audio Waveform & BD Cap. 123 Report)

1. **3 Real Fish Audio (`s1`) Hong Kong Cantonese Elder Incoming Calls (`public/audio/`)**:
   - `call_01_ceiling_spalling.mp3` — 陳婆婆（深水埗 B 座 12 樓客廳天花石屎剝落見生鏽鋼筋）→ `MBIS-SPALL-01` (`HIGH`, Cap. 123 §26)
   - `call_02_water_seepage_elec.mp3` — 李伯伯（土瓜灣舊唐樓 4 樓電掣箱隔離滲水滴落總掣怕跳掣火燭）→ `LIFE-SAFETY-999` (`CRITICAL_999`, Zero-Delay 999 + Cap. 344)
   - `call_03_window_hinge_typhoon.mp3` — 何婆婆（旺角 8 樓鋁窗拉釘鬆晒打風拍拍聲）→ `MWIS-WINDOW-06` (`HIGH`, Cap. 123 §30C MWIS)
   - Served via hardened binary HTTP `Range` (`206 Partial Content`) route `/audio/*.mp3` with strict path-traversal guards.
2. **Real Web Audio API `AnalyserNode` Waveform & Synchronized Code-Switch Transcripts**:
   - Clicking `📞 接聽長者來電` (or any of the 3 elder scenario pills) streams real Cantonese MP3 audio through `AudioContext` + `createMediaElementSource` + `AnalyserNode`, driving 60fps live frequency bars synchronized with Cantonese/English transcript bubbles and `/api/triage` dispatch.
3. **Real Microphone Live Cantonese/English Test (`🎙️ 真人咪高峰實測`) → `POST /api/triage`**:
   - Uses browser `SpeechRecognition` / `webkitSpeechRecognition` (`yue-Hant-HK` / `en-HK`) feeding straight into deterministic `/api/triage` with graceful text-input fallback if mic permissions are unavailable.
4. **1-Click Printable Buildings Department Cap. 123 Bilingual Emergency Dispatch Report (`🖨️ 列印屋宇署通報單`)**:
   - Opens `/api/tickets/:id/notice?autoprint=1`, strictly HTML-escaped and print-ready for PDF export with contractor license, SLA, ROI, bilingual SMS receipt, and SHA-256 hash-chain proof.
5. **Production v3.0 Foundations Retained**:
   - Official Twilio HMAC-SHA1 `X-Twilio-Signature` verification (`src/twilio-security.mjs`), spoken Chinese floor & slang NLP (`src/cantonese-nlp.mjs`), bilingual SMS/WhatsApp receipts (`POST /api/tickets/:id/send-sms`), 50-estate Cap. 123 MBIS Watchdog (`GET /api/analytics/estate-risk`), OWASP formula-safe RFC-4180 CSV ledger export (`GET /api/ledger/export.csv`), native RFC 6455 WebSocket + HTTP 400/413/1009 DoS guards.

## Quick Start (Zero External Dependencies — Pure Node 20+ ESM)

```bash
# Run all 21 automated security, Fish Audio MP3, /api/triage Cap. 123/MWIS/999, HMAC-SHA1, FSM & CSV tests
npm test

# Launch local Twilio ConversationRelay server + Taste 2.6 Minimalist Bilingual UI
npm start
# Open http://localhost:3288
```

## Connect a Real Live Twilio Phone Number in 60 Seconds
1. Expose local port `3288` via `cloudflared tunnel --url http://localhost:3288` (or `ngrok http 3288`).
2. Set `TWILIO_AUTH_TOKEN` and `PUBLIC_BASE_URL=https://<your-tunnel>` to enforce HMAC-SHA1 signature verification on `/twiml`.
3. In Twilio Console → Phone Numbers → Voice Webhook → set **A CALL COMES IN** to `https://<your-tunnel>/twiml` (`HTTP POST`).
4. Dial your Twilio number to stream `<ConversationRelay>` directly into `wss://<your-tunnel>/ws` with Cantonese/English STT, spoken-floor NLP, barge-in (`interrupt`), bilingual SMS receipts, and DTMF `9` emergency override.

# Devpost Ready-to-Paste Submission Pack — CivicVoice HK v2.0
> **Competition**: Twilio Voice AI Hackathon (`US$30,000 Cash` — Track 1: The Voice AI Agent, 1st Place $7,500)
> **Deadline**: `2027-01-25 5:00 PM PT` (`2027-01-26 09:00 HKT`)

## Project Tagline (<= 140 chars)
Multi-turn Cantonese/EN elderly building-safety hotline on Twilio ConversationRelay with Cap. 123 auto-dispatch & SHA-256 audit chain.

## Inspiration
Hong Kong has **over 28,000 private residential buildings aged 30+ years**, where hundreds of thousands of elderly residents live alone and struggle with smartphone apps or complex web portals when facing falling concrete, ceiling water seepage, blocked fire exits, or gas leaks. Real phone calls with elderly residents rarely happen in one rehearsed sentence—callers omit their floor number, switch to an English-speaking family member mid-call, or interrupt the agent when panicked. We built **CivicVoice HK v2.0** so any landline phone delivers both compassionate elderly care and measurable enterprise ROI for Hong Kong property managers and Incorporated Owners.

## What It Does
**CivicVoice HK v2.0** turns any standard phone call into a stateful bilingual (`yue-Hant-HK` / `en-HK`) building-safety concierge & statutory dispatch system built on **Twilio `<ConversationRelay>`**:
1. **Multi-Turn Conversation FSM & Barge-In Handling**: Tracks each `callSid` across `GREETING → DEFECT_INTAKE → LOCATION_CLARIFY → DISPATCH_CONFIRMED`, gently asking for missing district/unit slots on Turn 2, supporting mid-call Cantonese ↔ English switching, tracking real Twilio `interrupt` barge-ins, and allowing an **instant `<5ms` jump to `EMERGENCY_999` on any turn** (preserving previously collected address details!).
2. **Zero-Hallucination 999 Gate + Grounded BYO-LLM**: Gas leaks, fire/smoke, falling concrete, or pressing **DTMF `9`** strictly bypass external LLMs; non-emergencies classify under `Cap. 123 MBIS`, `Cap. 344`, `Cap. 572`, and `Cap. 618` with optional grounded Gemini/OpenAI phrasing.
3. **Enterprise Contractor Auto-Dispatch, ROI Strip & Hash-Chained Ledger**: Automatically dispatches vetted Hong Kong district crews (Sham Shui Po, Mong Kok, Wan Chai, Hung Hom, Kwun Tong), quantifies **Property-Management HK$ ROI savings**, links every event into a **tamper-evident SHA-256 hash chain (`GET /api/ledger/verify`)**, and exports **1-click print-ready Bilingual Cap. 123 / Cap. 344 Statutory Inspection Notices (`GET /api/tickets/:id/notice`)**.
4. **Zero-Dependency Native RFC 6455 WebSocket Engine**: Pure Node 20+ ESM handling masked browser & Twilio `<ConversationRelay>` frames (`setup`, `prompt`, `dtmf`, `interrupt`, `0x09` Ping → `0x0a` Pong) backed by **12/12 automated tests executing in `<300ms`**.

## <3-Minute YouTube Demo Script
- **0:00–0:25**: Hong Kong's 28,000+ aging tenements, elderly digital divide, and property-management hotline bottlenecks.
- **0:25–1:25**: Live Multi-Turn Call over Native WebSocket (`/ws`) — Turn 1: elderly caller reports concrete spalling in Cantonese without an address (`LOCATION_CLARIFY`); simulate a mid-sentence **Barge-In `interrupt`**; Turn 2: grandson switches to English (`Sham Shui Po, 6/F Flat B`) → ticket updates in-place to `DISPATCH_CONFIRMED`, Sham Shui Po MBIS crew auto-dispatches, and Enterprise ROI KPIs update live!
- **1:25–2:05**: Click **`📄 Print Cap. 123 Notice`** to showcase the official bilingual Traditional Chinese + English statutory dispatch & SHA-256 hash-chain notice, then click **`Verify`** on the SHA-256 Audit Ledger.
- **2:05–2:45**: Adversarial life-safety test — trigger Cantonese gas leak / press **DTMF `9`** → instant `<5ms` `EMERGENCY_999` jump bypassing LLM + show `npm test` (`12/12 PASS` in `<300ms`, zero npm dependencies).

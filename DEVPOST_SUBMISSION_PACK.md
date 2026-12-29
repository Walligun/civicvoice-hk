# Devpost Ready-to-Paste Submission Pack — CivicVoice HK
> **Competition**: Twilio Voice AI Hackathon (`US$30,000 Cash` — Track 1: The Voice AI Agent, 1st Place $7,500)
> **Deadline**: `2027-01-25 5:00 PM PT` (`2027-01-26 09:00 HKT`)

## Project Tagline (<= 140 chars)
Cantonese & English elderly building-safety voice hotline powered by Twilio ConversationRelay, Cap. 123 MBIS triage, and a hard 999 safety gate.

## Inspiration
Hong Kong has **over 28,000 private residential buildings aged 30+ years**, where hundreds of thousands of elderly residents live alone and struggle with smartphone apps or complex web portals when facing falling concrete, ceiling water seepage, blocked fire exits, or gas leaks. Every elderly person knows how to pick up a telephone and speak Cantonese—so we built a voice agent they actually want to call back.

## What It Does
**CivicVoice HK** turns any standard phone call into an empathetic, real-time bilingual (`yue-Hant-HK` / `en-HK`) building safety concierge built on **Twilio `<ConversationRelay>`**:
1. **Zero-Hallucination 999 Life-Safety Hard Gate**: Gas leaks, fire/smoke, falling concrete, or pressing **DTMF `9`** bypasses LLM generation completely—triggering immediate calm Cantonese evacuation instructions, 999 escalation, and an instant crimson SOS pulse on the dispatcher's Hong Kong 18-district map.
2. **Deterministic Statutory Triage**: Automatically classifies structural spalling (`Cap. 123 MBIS`, 24h SLA), ceiling seepage (`Cap. 344` / Joint Office, 48h SLA), blocked fire doors (`Cap. 572`, 12h SLA), and lift/handrail hazards (`Cap. 618`) with tamper-evident **SHA-256 voice receipts**.
3. **Real Twilio ConversationRelay WebSocket + Live Wire Inspector**: Implements a zero-dependency RFC 6455 WebSocket server (`ws://.../ws`) handling authentic Twilio events (`setup`, `prompt`, `interrupt` barge-in, `dtmf`) alongside a live Dispatcher Control Room featuring a Hong Kong district heat map, Web Audio DTMF keypad, and live JSON frame inspector.

## <3-Minute YouTube Demo Script
- **0:00–0:30**: Problem of Hong Kong's 28,000+ aging tenements & elderly digital divide.
- **0:30–1:30**: Live phone call demo (real Twilio phone number pointed to `/twiml` OR live browser phone simulator!) — test Cantonese water-seepage report (watch HK map light up in Mong Kok + Cap. 344 ticket + SHA-256 receipt + Twilio `<ConversationRelay>` JSON wire frames!).
- **1:30–2:15**: Adversarial safety test — speak a Cantonese gas-leak alert OR press DTMF `9` → instant zero-delay 999 life-safety gate!
- **2:15–2:45**: Show `npm test` (4/4 passing including live RFC 6455 WebSocket round-trip) and open-source MIT repo.

import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCivicVoiceServer } from '../src/server.mjs';
import {
  buildConversationRelayTwiml,
  evaluateVoiceUtterance,
  extractBuildingAndUnit,
} from '../src/triage.mjs';
import { enhanceReplyWithByoLlm, buildGroundedSystemPrompt } from '../src/llm-bridge.mjs';
import {
  encodeWsTextFrame,
  encodeWsPingFrame,
  decodeWsFrames,
} from '../src/ws-codec.mjs';
import { createConversationFsm, FSM_STATES } from '../src/conversation-fsm.mjs';
import {
  assignContractorAndRoi,
  createAuditLedger,
  verifyLedgerIntegrity,
  computeEnterpriseKpis,
  GENESIS_HASH,
} from '../src/dispatch-engine.mjs';
import {
  computeTwilioSignature,
  verifyTwilioSignature,
  getSignatureVerificationStatus,
} from '../src/twilio-security.mjs';
import {
  chineseNumeralToArabic,
  analyzeCantoneseUtterance,
  buildBilingualSmsReceipt,
} from '../src/cantonese-nlp.mjs';
import {
  sanitizeCsvCell,
  CSV_AUDIT_HEADERS,
} from '../src/analytics-engine.mjs';

/** Minimal RFC-4180 CSV row parser for verifying formula-injection neutralization */
function parseRfc4180Csv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

test('1. Hard 999 life-safety gate triggers immediately for Cantonese gas leak', () => {
  const res = evaluateVoiceUtterance('救命呀！廚房聞到好大陣煤氣味！');
  assert.equal(res.action, 'escalate_999');
  assert.equal(res.ticket.severity, 'CRITICAL_999');
  assert.equal(res.ticket.escalatedTo999, true);
  assert.match(res.reply, /999/);
  assert.equal(res.ticket.sha256.length, 64);
});

test('2. BYO-LLM bridge strictly bypasses external LLM on 999 emergencies and grounds non-emergencies', async () => {
  const sos = evaluateVoiceUtterance('救命！煤氣漏氣！');
  const sosOut = await enhanceReplyWithByoLlm({
    utterance: '救命！煤氣漏氣！',
    triageResult: sos,
    geminiKey: 'fake-key-must-never-be-called',
    openaiKey: 'fake-openai-key-must-never-be-called',
  });
  assert.equal(sosOut.llmProvider, 'deterministic_999_hard_gate');

  const leak = evaluateVoiceUtterance('旺角8樓C室天花滲水');
  assignContractorAndRoi(leak.ticket);
  const prompt = buildGroundedSystemPrompt(leak.ticket, {
    fsmState: 'LOCATION_CLARIFY',
    missingSlots: ['unit'],
  });
  assert.match(prompt, new RegExp(leak.ticket.id));
  assert.match(prompt, /Assigned Contractor/);
  const offOut = await enhanceReplyWithByoLlm({
    utterance: '旺角8樓C室天花滲水',
    triageResult: leak,
    geminiKey: '',
    openaiKey: '',
  });
  assert.equal(offOut.llmProvider, 'deterministic_offline');
});

test('3. Statutory triage maps Cap. 123, Cap. 344, Cap. 572, Cap. 618 & extracts locations cleanly', () => {
  const spall = evaluateVoiceUtterance('My flat in Wan Chai 5/F has concrete spalling with rusty rebar.');
  assert.equal(spall.ticket.code, 'MBIS-SPALL-01');
  assert.equal(spall.ticket.slaHours, 24);
  assert.equal(spall.ticket.district, 'Wan Chai');
  assert.equal(spall.ticket.unit, '5/F');
  assert.match(spall.ticket.statutoryRef, /Cap\. 123/);

  const fire = evaluateVoiceUtterance('紅磡3樓後樓梯防煙門壞咗仲雜物阻塞');
  assert.equal(fire.ticket.code, 'FIRE-EXIT-03');
  assert.equal(fire.ticket.slaHours, 12);
  assert.match(fire.ticket.statutoryRef, /Cap\. 572/);

  const lift = evaluateVoiceUtterance('觀塘大廈走廊黑晒壞燈同樓梯扶手鬆咗');
  assert.equal(lift.ticket.code, 'LIFT-COMMON-04');
  assert.match(lift.ticket.statutoryRef, /Cap\. 618/);

  // Ensure "My flat in..." without floor does NOT false-match "flat in" as a unit
  const partialLoc = extractBuildingAndUnit('My flat in Kwun Tong has ceiling water leak');
  assert.equal(partialLoc.hasDistrict, true);
  assert.equal(partialLoc.hasUnit, false);
});

test('4. TwiML generator outputs valid interruptible Twilio ConversationRelay XML', () => {
  const xml = buildConversationRelayTwiml({ wsUrl: 'wss://civicvoice.example.com/ws', lang: 'yue-Hant-HK' });
  assert.match(xml, /<ConversationRelay/);
  assert.match(xml, /wss:\/\/civicvoice\.example\.com\/ws/);
  assert.match(xml, /transcriptionLanguage="yue-Hant-HK"/);
  assert.match(xml, /interruptible="true"/);
  assert.match(xml, /dtmfDetection="true"/);
});

test('5. Multi-Turn FSM handles GREETING -> DEFECT_INTAKE -> LOCATION_CLARIFY -> DISPATCH_CONFIRMED & mid-call language switch', () => {
  const tickets = [];
  const ledger = createAuditLedger();
  const fsm = createConversationFsm({ tickets, auditLedger: ledger });

  // Turn 1: Elderly caller checks if anyone is on the line
  const t1 = fsm.processUtterance('CA-FSM-100', '喂？你好呀姑娘');
  assert.equal(t1.fsmState, FSM_STATES.DEFECT_INTAKE);
  assert.equal(t1.ticket, null);
  assert.equal(tickets.length, 0);

  // Turn 2: Reports concrete spalling in Cantonese WITHOUT district or unit -> LOCATION_CLARIFY
  const t2 = fsm.processUtterance('CA-FSM-100', '廚房天花有塊石屎剝落見埋生鏽鋼筋，好驚呀！');
  assert.equal(t2.fsmState, FSM_STATES.LOCATION_CLARIFY);
  assert.deepEqual(t2.missingSlots, ['district', 'unit']);
  assert.equal(tickets.length, 1);
  const createdId = t2.ticket.id;
  assert.equal(t2.ticket.dispatch.dispatchStatus, 'STANDBY_AWAITING_LOCATION');

  // Turn 3: Grandson takes phone, switches to English mid-call, supplies Sham Shui Po + 6/F Flat B
  const t3 = fsm.processUtterance(
    'CA-FSM-100',
    'Hello, grandson speaking in English — our address is Sham Shui Po, 6/F Flat B.'
  );
  assert.equal(t3.fsmState, FSM_STATES.DISPATCH_CONFIRMED);
  assert.equal(t3.lang, 'en-HK');
  assert.equal(t3.languageSwitches, 1);
  assert.equal(t3.ticketUpdated, true);
  assert.equal(tickets.length, 1, 'Must update active ticket in-place without creating duplicate');
  assert.equal(t3.ticket.id, createdId);
  assert.equal(t3.ticket.district, 'Sham Shui Po');
  assert.equal(t3.ticket.unit, '6/F Flat B');
  assert.equal(t3.ticket.dispatch.dispatchStatus, 'CREW_EN_ROUTE');
  assert.match(t3.ticket.dispatch.contractorNameEn, /Sham Shui Po/);
  assert.deepEqual(t3.stateHistory, [
    FSM_STATES.GREETING,
    FSM_STATES.DEFECT_INTAKE,
    FSM_STATES.LOCATION_CLARIFY,
    FSM_STATES.DISPATCH_CONFIRMED,
  ]);
  assert.equal(ledger.verify().valid, true);
});

test('6. Multi-Turn FSM supports instant interruptible jump to EMERGENCY_999 on ANY turn preserving known address', () => {
  const tickets = [];
  const ledger = createAuditLedger();
  const fsm = createConversationFsm({ tickets, auditLedger: ledger });

  // Turn 1: Caller reports seepage in Mong Kok (missing unit -> LOCATION_CLARIFY)
  const t1 = fsm.processUtterance('CA-SOS-JUMP', '我住旺角，屋企天花漏水');
  assert.equal(t1.fsmState, FSM_STATES.LOCATION_CLARIFY);

  // Barge-in interrupt arrives mid-TTS
  const snapAfterInterrupt = fsm.processInterrupt('CA-SOS-JUMP', {
    utteranceUntilInterrupt: '婆婆唔使擔心...',
    durationUntilInterruptMs: 620,
  });
  assert.equal(snapAfterInterrupt.interruptCount, 1);

  // Turn 2: Caller smells gas leak! Must immediately jump to EMERGENCY_999 & preserve Mong Kok district!
  const t2 = fsm.processUtterance('CA-SOS-JUMP', '弊喇！依家突然聞到好大陣煤氣漏氣味呀！');
  assert.equal(t2.fsmState, FSM_STATES.EMERGENCY_999);
  assert.equal(t2.action, 'escalate_999');
  assert.equal(t2.ticket.escalatedTo999, true);
  assert.equal(t2.ticket.district, '旺角');
  assert.match(t2.ticket.id, /^SOS-999-/);
});

test('7. Enterprise Contractor Auto-Dispatch matches HK districts & computes transparent Property-Mgmt ROI', () => {
  const districts = [
    { input: '深水埗', expectedZone: 'Sham Shui Po', code: 'MBIS-SPALL-01' },
    { input: 'Mong Kok', expectedZone: 'Mong Kok', code: 'CAP344-LEAK-02' },
    { input: 'Wan Chai', expectedZone: 'Wan Chai', code: 'FIRE-EXIT-03' },
    { input: '紅磡', expectedZone: 'Hung Hom', code: 'LIFT-COMMON-04' },
    { input: 'Kwun Tong', expectedZone: 'Kwun Tong', code: 'MBIS-SPALL-01' },
  ];

  const sampleTickets = districts.map((d, idx) => {
    const t = {
      id: `CV-TEST-0${idx}`,
      code: d.code,
      district: d.input,
      unit: '8/F Flat A',
      escalatedTo999: false,
    };
    const dispatch = assignContractorAndRoi(t);
    assert.equal(dispatch.districtZone, d.expectedZone);
    assert.ok(dispatch.etaMinutes > 0 && dispatch.etaMinutes < 240);
    assert.ok(dispatch.estRepairHkd > 0);
    assert.equal(
      dispatch.roi.totalNetSavingsHkd,
      dispatch.roi.callCenterSavingsHkd + dispatch.roi.avoidedEscalationHkd
    );
    return t;
  });

  const kpis = computeEnterpriseKpis({
    tickets: sampleTickets,
    ledgerIntegrity: { valid: true, totalEntries: 5, headHash: 'abc' },
    triageLatenciesMs: [1.2, 2.4, 1.8],
  });
  assert.equal(kpis.autonomousResolutionRatePct, 100);
  assert.ok(kpis.avgTriageLatencyMs < 50);
  assert.ok(kpis.totalPropertyMgmtSavingsHkd > 15000);
});

test('8. Cryptographic Hash-Chained Audit Ledger verifies valid chain and catches post-call tampering', () => {
  const ledger = createAuditLedger();
  const b0 = ledger.append({
    eventType: 'TICKET_CREATED',
    ticketId: 'CV-SPALL-1111',
    callSid: 'CA-1',
    summary: { district: 'Sham Shui Po', estRepairHkd: 4800 },
  });
  const b1 = ledger.append({
    eventType: 'DISPATCH_CONFIRMED',
    ticketId: 'CV-SPALL-1111',
    callSid: 'CA-1',
    summary: { district: 'Sham Shui Po', unit: '6樓B室', savingsHkd: 6585 },
  });
  const b2 = ledger.append({
    eventType: 'EMERGENCY_999_ESCALATED',
    ticketId: 'SOS-999-2222',
    callSid: 'CA-2',
    summary: { district: 'Mong Kok', severity: 'CRITICAL_999' },
  });

  assert.equal(b0.prevHash, GENESIS_HASH);
  assert.equal(b1.prevHash, b0.entryHash);
  assert.equal(b2.prevHash, b1.entryHash);

  const okCheck = ledger.verify();
  assert.equal(okCheck.valid, true);
  assert.equal(okCheck.totalEntries, 3);
  assert.equal(okCheck.headHash, b2.entryHash);

  // Adversarial tamper test #1: mutate repair cost in block #0
  const cloned = JSON.parse(JSON.stringify(ledger.getEntries()));
  cloned[0].summary.estRepairHkd = 999999;
  const tamperCheck1 = verifyLedgerIntegrity(cloned);
  assert.equal(tamperCheck1.valid, false);
  assert.equal(tamperCheck1.brokenAtIndex, 0);
  assert.match(tamperCheck1.reason, /tamper detected/i);

  // Adversarial tamper test #2: break prevHash link on block #2
  const cloned2 = JSON.parse(JSON.stringify(ledger.getEntries()));
  cloned2[2].prevHash = 'f'.repeat(64);
  const tamperCheck2 = verifyLedgerIntegrity(cloned2);
  assert.equal(tamperCheck2.valid, false);
  assert.equal(tamperCheck2.brokenAtIndex, 2);
  assert.match(tamperCheck2.reason, /prevHash/i);
});

test('9. RFC 6455 WebSocket codec decodes masked browser frames, 126-len payloads & fragmented chunks', () => {
  const longPayload = JSON.stringify({
    type: 'prompt',
    voicePrompt: '深水埗6樓B室石屎剝落見埋生鏽鋼筋，麻煩快啲派註冊結構工程師同師傅上門檢查！'.repeat(3),
  });
  assert.ok(Buffer.byteLength(longPayload) >= 126);

  const maskedText = encodeWsTextFrame(longPayload, { mask: true });
  const maskedPing = encodeWsPingFrame('hb-ping-42', { mask: true });
  const combined = Buffer.concat([maskedText, maskedPing]);

  // Feed first half, ensure partial frame buffering holds cleanly
  const half = Math.floor(maskedText.length / 2);
  const part1 = decodeWsFrames(combined.subarray(0, half));
  assert.equal(part1.messages.length, 0);
  assert.equal(part1.remaining.length, half);

  // Feed remainder and decode both masked text + masked ping
  const full = decodeWsFrames(Buffer.concat([part1.remaining, combined.subarray(half)]));
  assert.equal(full.messages.length, 2);
  assert.equal(full.messages[0].opcode, 0x01);
  assert.equal(full.messages[0].masked, true);
  assert.equal(full.messages[0].text, longPayload);
  assert.equal(full.messages[1].opcode, 0x09);
  assert.equal(full.messages[1].payload.toString('utf8'), 'hb-ping-42');
});

test('10. Live RFC 6455 WebSocket handles masked browser/Twilio frames, Ping/Pong, Barge-In, Multi-Turn & DTMF 9', async () => {
  const server = createCivicVoiceServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  try {
    const receivedFrames = await new Promise((resolve, reject) => {
      const frames = [];
      const sock = net.createConnection({ port, host: '127.0.0.1' }, () => {
        const key = crypto.randomBytes(16).toString('base64');
        sock.write(
          `GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
        );
      });

      let upgraded = false;
      let acc = Buffer.alloc(0);
      let step = 0;
      const timer = setTimeout(() => {
        sock.destroy();
        reject(new Error(`WS multi-turn timeout at step ${step}, frames=${frames.length}`));
      }, 3000);

      sock.on('data', (chunk) => {
        if (!upgraded) {
          const str = chunk.toString('utf8');
          if (str.includes('101 Switching Protocols')) {
            upgraded = true;
            // Send masked Ping (0x09) + masked setup + masked Turn 1 (missing location)
            sock.write(encodeWsPingFrame('twilio-keepalive', { mask: true }));
            sock.write(encodeWsTextFrame(JSON.stringify({ type: 'setup', callSid: 'CA-WS-MULTI' }), { mask: true }));
            sock.write(
              encodeWsTextFrame(
                JSON.stringify({ type: 'prompt', voicePrompt: '天花漏水滲水好嚴重呀！' }),
                { mask: true }
              )
            );
          }
          return;
        }

        acc = Buffer.concat([acc, chunk]);
        const { messages, remaining } = decodeWsFrames(acc);
        acc = remaining;

        for (const m of messages) {
          frames.push(m);
          if (m.opcode === 0x01) {
            step += 1;
            if (step === 1) {
              // After Turn 1 reply (LOCATION_CLARIFY), send masked Barge-In interrupt + masked Turn 2 slot-fill!
              sock.write(
                encodeWsTextFrame(
                  JSON.stringify({
                    type: 'interrupt',
                    utteranceUntilInterrupt: '請問您住喺邊一區',
                    durationUntilInterruptMs: 510,
                  }),
                  { mask: true }
                )
              );
              sock.write(
                encodeWsTextFrame(
                  JSON.stringify({ type: 'prompt', voicePrompt: '我住旺角8樓C室' }),
                  { mask: true }
                )
              );
            } else if (step === 2) {
              // After Turn 2 reply (DISPATCH_CONFIRMED), press masked DTMF '9' emergency override!
              sock.write(encodeWsTextFrame(JSON.stringify({ type: 'dtmf', digit: '9' }), { mask: true }));
            } else if (step === 3) {
              clearTimeout(timer);
              sock.destroy();
              resolve(frames);
            }
          }
        }
      });
      sock.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
    });

    // Verify 0x0a Pong echoed exact 'twilio-keepalive' payload
    const pong = receivedFrames.find((f) => f.opcode === 0x0a);
    assert.ok(pong, 'Server must reply with 0x0a Pong frame');
    assert.equal(pong.payload.toString('utf8'), 'twilio-keepalive');

    const textPayloads = receivedFrames.filter((f) => f.opcode === 0x01).map((f) => JSON.parse(f.text));
    assert.equal(textPayloads.length, 3);
    // Reply 1 asked for missing district/unit
    assert.match(textPayloads[0].token, /邊一區/);
    // Reply 2 confirmed Mong Kok 8樓C室 dispatch
    assert.match(textPayloads[1].token, /旺角/);
    assert.match(textPayloads[1].token, /8樓C室/);
    // Reply 3 triggered 999 SOS from DTMF '9'
    assert.match(textPayloads[2].token, /999/);

    // Check barge-in count persisted on FSM session
    const snap = server.fsm.getSessionSnapshot('CA-WS-MULTI');
    assert.equal(snap.interruptCount, 1);
    assert.equal(snap.state, FSM_STATES.EMERGENCY_999);
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

test('11. Official Bilingual Statutory Notice Exporter serves print-ready HTML & neutralizes XSS', async () => {
  const server = createCivicVoiceServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  try {
    // Inject an adversarial XSS attempt inside caller voice utterance
    const simRes = await fetch(`http://127.0.0.1:${port}/api/simulate-turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        utterance: '深水埗6樓B室石屎剝落 <script>alert("xss")</script>',
      }),
    });
    const simData = await simRes.json();
    assert.ok(simData.ticket?.id);

    const noticeRes = await fetch(
      `http://127.0.0.1:${port}/api/tickets/${encodeURIComponent(simData.ticket.id)}/notice`
    );
    assert.equal(noticeRes.status, 200);
    assert.match(noticeRes.headers.get('content-type') || '', /text\/html/);
    const html = await noticeRes.text();

    // Must contain Bilingual Statutory headers, Cap. 123, Contractor & Verified Hash Chain
    assert.match(html, /香港樓宇安全語音分流及法定維修派單通知書/);
    assert.match(html, /Buildings Ordinance \(Cap\. 123 \/ Cap\. 344\)/);
    assert.match(html, /VERIFIED ✓/);
    // Must strictly HTML-escape <script> tag
    assert.ok(!html.includes('<script>alert("xss")</script>'), 'Raw <script> tag must never appear unescaped');
    assert.ok(html.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'));

    // Unknown ticket returns 404
    const missRes = await fetch(`http://127.0.0.1:${port}/api/tickets/NON-EXISTENT/notice`);
    assert.equal(missRes.status, 404);
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

test('12. Live HTTP /api/ledger/verify, /api/tickets KPIs, /api/simulate-interrupt & /health v3.0 round-trip', async () => {
  const server = createCivicVoiceServer({ twilioAuthToken: '' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  try {
    const healthRes = await fetch(`http://127.0.0.1:${port}/health`);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.version, '4.5.0');
    assert.equal(health.signatureVerificationMode, 'demo_bypass_no_auth_token');
    assert.equal(health.ledgerVerified, true);

    const intRes = await fetch(`http://127.0.0.1:${port}/api/simulate-interrupt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        callSid: 'CA-HTTP-INT',
        utteranceUntilInterrupt: 'Testing HTTP barge-in fallback',
        durationUntilInterruptMs: 740,
      }),
    });
    const intJson = await intRes.json();
    assert.equal(intJson.ok, true);
    assert.equal(intJson.session.interruptCount, 1);

    const verifyRes = await fetch(`http://127.0.0.1:${port}/api/ledger/verify`);
    const verifyJson = await verifyRes.json();
    assert.equal(verifyJson.integrity.valid, true);
    assert.ok(verifyJson.entries.length >= 2);

    const ticketsRes = await fetch(`http://127.0.0.1:${port}/api/tickets`);
    const ticketsJson = await ticketsRes.json();
    assert.equal(ticketsJson.kpis.autonomousResolutionRatePct, 100);
    assert.ok(ticketsJson.kpis.totalPropertyMgmtSavingsHkd >= 6585);
    assert.equal(ticketsJson.signatureVerificationMode, 'demo_bypass_no_auth_token');
    assert.ok(ticketsJson.estateRisk && ticketsJson.estateRisk.portfolioProjection.portfolioEstates === 50);
    assert.equal(ticketsJson.ledgerIntegrity.valid, true);
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

test('13. Security & DoS hardening: /twiml XML-escaping, security headers, HTTP 400/413 & WS 128KB DoS guard', async () => {
  const server = createCivicVoiceServer({ twilioAuthToken: '' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // (a) Security headers & XML attribute injection defense on /twiml
    const twimlRes = await fetch(`${base}/twiml?lang=${encodeURIComponent('yue" /><Say>pwn</Say><x a="')}`);
    assert.equal(twimlRes.status, 200);
    assert.equal(twimlRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(twimlRes.headers.get('x-frame-options'), 'DENY');
    const twimlXml = await twimlRes.text();
    assert.ok(!twimlXml.includes('<Say>pwn</Say>'), 'Injected TwiML verb must be XML-escaped');
    assert.ok(twimlXml.includes('&lt;Say&gt;pwn&lt;/Say&gt;'));

    // (b) Malformed JSON -> HTTP 400
    const badJson = await fetch(`${base}/api/simulate-turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"utterance": invalid_json',
    });
    assert.equal(badJson.status, 400);

    // (c) Oversized >256 KB body -> HTTP 413 Payload Too Large
    const hugeBody = JSON.stringify({ utterance: 'A'.repeat(280_000) });
    const tooBig = await fetch(`${base}/api/simulate-turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: hugeBody,
    });
    assert.equal(tooBig.status, 413);

    // (d) Oversized >128 KB WebSocket payload -> RFC 6455 1009 Close Frame
    const closeStatus = await new Promise((resolve, reject) => {
      const sock = net.createConnection({ port, host: '127.0.0.1' }, () => {
        const key = crypto.randomBytes(16).toString('base64');
        sock.write(
          `GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
        );
      });
      let upgraded = false;
      const timer = setTimeout(() => {
        sock.destroy();
        reject(new Error('WS 128KB DoS guard timeout'));
      }, 3000);
      sock.on('data', (chunk) => {
        if (!upgraded) {
          if (chunk.toString('utf8').includes('101 Switching Protocols')) {
            upgraded = true;
            // Send a real masked RFC 6455 text frame exceeding the 128 KB server buffer cap
            sock.write(encodeWsTextFrame('A'.repeat(140_000), { mask: true }));
          }
          return;
        }
        const { messages } = decodeWsFrames(chunk);
        const closeFrame = messages.find((m) => m.opcode === 0x08);
        if (closeFrame) {
          clearTimeout(timer);
          const code = closeFrame.payload.length >= 2 ? closeFrame.payload.readUInt16BE(0) : 0;
          sock.destroy();
          resolve(code);
        }
      });
      sock.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    assert.equal(closeStatus, 1009, 'Server must send RFC 6455 1009 Message Too Big close frame over 128KB');
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

test('14. Official Twilio HMAC-SHA1 X-Twilio-Signature verification enforces valid -> 200 and tampered/missing -> 403', async () => {
  const authToken = 'twilio-secret-auth-token-v3-hk';
  const server = createCivicVoiceServer({ twilioAuthToken: authToken });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // /health must report enforced_hmac_sha1
    assert.equal(getSignatureVerificationStatus(authToken), 'enforced_hmac_sha1');
    const healthRes = await fetch(`${base}/health`);
    const health = await healthRes.json();
    assert.equal(health.signatureVerificationMode, 'enforced_hmac_sha1');

    // (a) Valid signed POST /twiml (application/x-www-form-urlencoded) -> 200 TwiML XML
    const webhookUrl = `${base}/twiml`;
    const postParams = {
      CallSid: 'CA-TWILIO-HMAC-9901',
      From: '+85291234567',
      To: '+85230001234',
      lang: 'yue-Hant-HK',
    };
    const validSig = computeTwilioSignature({ authToken, url: webhookUrl, params: postParams });
    assert.equal(
      verifyTwilioSignature({ authToken, signature: validSig, url: webhookUrl, params: postParams }).valid,
      true
    );

    const formBody = new URLSearchParams(postParams).toString();
    const okPost = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Twilio-Signature': validSig,
      },
      body: formBody,
    });
    assert.equal(okPost.status, 200);
    const okXml = await okPost.text();
    assert.match(okXml, /<ConversationRelay/);

    // (b) Tampered X-Twilio-Signature header -> 403
    const badSig = computeTwilioSignature({
      authToken: 'wrong-attacker-token',
      url: webhookUrl,
      params: postParams,
    });
    const tamperedSigRes = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Twilio-Signature': badSig,
      },
      body: formBody,
    });
    assert.equal(tamperedSigRes.status, 403);
    const tamperedSigJson = await tamperedSigRes.json();
    assert.equal(tamperedSigJson.signatureVerificationMode, 'enforced_hmac_sha1');

    // (c) Tampered POST body after signing -> 403
    const tamperedBodyRes = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Twilio-Signature': validSig,
      },
      body: new URLSearchParams({ ...postParams, From: '+85299999999' }).toString(),
    });
    assert.equal(tamperedBodyRes.status, 403);

    // (d) Missing X-Twilio-Signature header -> 403
    const missingSigRes = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody,
    });
    assert.equal(missingSigRes.status, 403);

    // (e) Valid signed GET /twiml?lang=en-US -> 200; unsigned GET -> 403
    const getUrl = `${base}/twiml?lang=en-US`;
    const getSig = computeTwilioSignature({ authToken, url: getUrl, params: {} });
    const okGet = await fetch(getUrl, { headers: { 'X-Twilio-Signature': getSig } });
    assert.equal(okGet.status, 200);
    assert.match(await okGet.text(), /transcriptionLanguage="en-US"/);

    const noSigGet = await fetch(getUrl);
    assert.equal(noSigGet.status, 403);
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

test('15. Cantonese-English code-switch NLP & spoken Chinese floor/slang parsing (六樓B室, 十二樓三號, 石屎爆開, 𨋢困人)', () => {
  // Spoken Chinese numerals -> Arabic digits
  assert.equal(chineseNumeralToArabic('六'), '6');
  assert.equal(chineseNumeralToArabic('十二'), '12');
  assert.equal(chineseNumeralToArabic('廿五'), '25');
  assert.equal(chineseNumeralToArabic('三零四'), '304');

  // Spoken floor 六樓B室 + colloquial slang 石屎爆開 -> Cap. 123 MBIS-SPALL-01
  const spall = evaluateVoiceUtterance('深水埗六樓B室天花石屎爆開，好驚跌落嚟！');
  assert.equal(spall.ticket.code, 'MBIS-SPALL-01');
  assert.equal(spall.ticket.district, '深水埗');
  assert.equal(spall.ticket.unit, '6樓B室');
  assert.ok(spall.nlp.matchedSlang.includes('SLANG_CONCRETE_SPALL_123'));

  // Spoken floor 十二樓三號 + 水喉爆裂 -> Cap. 344 CAP344-LEAK-02 (not misrouted to concrete spalling!)
  const pipe = evaluateVoiceUtterance('旺角十二樓三號水喉爆裂，滲水濕晒！');
  assert.equal(pipe.ticket.code, 'CAP344-LEAK-02');
  assert.equal(pipe.ticket.district, '旺角');
  assert.equal(pipe.ticket.unit, '12樓3號');
  assert.ok(pipe.nlp.matchedSlang.includes('SLANG_PIPE_BURST_344'));

  // Authentic Cantonese-English code-switching
  const cs = evaluateVoiceUtterance('深水埗 6/F B 室 ceiling water seepage 見到 rusty rebar');
  const csAnalysis = analyzeCantoneseUtterance('深水埗 6/F B 室 ceiling water seepage 見到 rusty rebar');
  assert.equal(csAnalysis.isCodeSwitched, true);
  assert.equal(cs.ticket.codeSwitched, true);
  assert.equal(cs.ticket.district, '深水埗');
  assert.equal(cs.ticket.unit, '6/F B 室');
  assert.equal(cs.ticket.code, 'MBIS-SPALL-01');
  assert.ok(cs.ticket.matchedCodes.includes('CAP344-LEAK-02'));

  // Colloquial Cantonese life-safety slang 𨋢困人 -> instant 999 escalation
  const liftTrapped = evaluateVoiceUtterance('救命！紅磡十二樓三號𨋢困人呀！');
  assert.equal(liftTrapped.action, 'escalate_999');
  assert.equal(liftTrapped.ticket.severity, 'CRITICAL_999');
  assert.equal(liftTrapped.ticket.escalatedTo999, true);
  assert.equal(liftTrapped.ticket.unit, '12樓3號');
  assert.ok(liftTrapped.nlp.matchedSlang.includes('SLANG_LIFT_TRAPPED_999'));
});

test('16. Bilingual Resident & Property-Manager SMS/WhatsApp Dispatch Receipt attaches on confirmed dispatches & POST /send-sms', async () => {
  const server = createCivicVoiceServer({ twilioAuthToken: '' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // Turn 1 missing location -> LOCATION_CLARIFY should NOT prematurely emit smsReceipt
    const t1Res = await fetch(`${base}/api/simulate-turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        callSid: 'CA-SMS-FLOW',
        utterance: '屋企天花石屎爆開見埋鋼筋呀！',
      }),
    });
    const t1 = await t1Res.json();
    assert.equal(t1.fsmState, FSM_STATES.LOCATION_CLARIFY);
    assert.equal(t1.smsReceipt, null);

    // Turn 2 fills spoken Chinese floor -> DISPATCH_CONFIRMED attaches Bilingual SMS Receipt!
    const t2Res = await fetch(`${base}/api/simulate-turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        callSid: 'CA-SMS-FLOW',
        utterance: '係觀塘六樓B室呀',
      }),
    });
    const t2 = await t2Res.json();
    assert.equal(t2.fsmState, FSM_STATES.DISPATCH_CONFIRMED);
    assert.ok(t2.smsReceipt, 'Confirmed dispatch must include Bilingual SMS Receipt');
    assert.equal(t2.smsReceipt.receiptId, `SMS-${t2.ticket.id}`);
    assert.equal(t2.smsReceipt.statutoryShortRef, 'Cap. 123');
    assert.equal(t2.smsReceipt.ledgerReceiptPrefix, t2.ticket.ledgerEntryHash.slice(0, 16));
    assert.match(t2.smsReceipt.residentMessageZh, /安居聲線 CivicVoice HK 派單確認/);
    assert.match(t2.smsReceipt.residentMessageZh, /6樓B室/);
    assert.match(t2.smsReceipt.managerMessageEn, /CivicVoice HK PM Dispatch/);
    assert.match(t2.smsReceipt.combinedBody, /---/);

    // Verify 999 SOS receipt copy via buildBilingualSmsReceipt directly
    const sosRes = await fetch(`${base}/api/simulate-turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        callSid: 'CA-SMS-999',
        utterance: '紅磡大廈𨋢困人呀！',
      }),
    });
    const sosData = await sosRes.json();
    assert.ok(sosData.smsReceipt);
    assert.match(sosData.smsReceipt.residentMessageZh, /999 緊急救援/);
    assert.match(sosData.smsReceipt.managerMessageEn, /SOS Dispatch/);

    // Live POST /api/tickets/:id/send-sms endpoint (dry-run mode) + 404 check
    const sendRes = await fetch(`${base}/api/tickets/${encodeURIComponent(t2.ticket.id)}/send-sms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: '+85298887777' }),
    });
    assert.equal(sendRes.status, 200);
    const sendJson = await sendRes.json();
    assert.equal(sendJson.delivery.ok, true);
    assert.equal(sendJson.delivery.mode, 'dry_run_simulated');
    assert.equal(sendJson.delivery.to, '+85298887777');
    assert.equal(sendJson.smsReceipt.receiptId, `SMS-${t2.ticket.id}`);

    const missSms = await fetch(`${base}/api/tickets/UNKNOWN-999/send-sms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(missSms.status, 404);

    // Direct helper null-safety check
    assert.equal(buildBilingualSmsReceipt(null), null);
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

test('17. Enterprise Estate-Risk Watchdog & 50-Estate Portfolio Cost-Avoidance Analytics (GET /api/analytics/estate-risk)', async () => {
  const server = createCivicVoiceServer({ twilioAuthToken: '' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // Seed ticket already has 1 Sham Shui Po spalling case; add repeat Sham Shui Po + Mong Kok leak + Hung Hom 999
    const calls = [
      { callSid: 'CA-RISK-1', utterance: '深水埗十二樓三號水喉爆裂滲水！' },
      { callSid: 'CA-RISK-2', utterance: '旺角8樓C室天花漏水發霉' },
      { callSid: 'CA-RISK-3', utterance: '救命！紅磡六樓B室𨋢困人呀！' },
    ];
    for (const c of calls) {
      const r = await fetch(`${base}/api/simulate-turn`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(c),
      });
      assert.equal(r.status, 200);
    }

    const res = await fetch(`${base}/api/analytics/estate-risk?estates=50`);
    assert.equal(res.status, 200);
    const analytics = await res.json();

    assert.equal(analytics.totalTicketsAnalyzed, 4);
    assert.ok(analytics.overallPortfolioRiskScore > 0 && analytics.overallPortfolioRiskScore <= 100);
    assert.ok(analytics.mbisHotspotCount >= 2, 'Sham Shui Po (repeat/spalling) & Hung Hom (999) must flag MBIS');

    const ssp = analytics.districtProfiles.find((d) => d.district === 'Sham Shui Po');
    const hh = analytics.districtProfiles.find((d) => d.district === 'Hung Hom');
    assert.ok(ssp && ssp.ticketCount === 2 && ssp.mandatoryMbisFlag === true);
    assert.ok(hh && hh.critical999Count === 1 && hh.riskTier === 'CRITICAL_WATCH');
    // Sorted descending by riskScore
    for (let i = 1; i < analytics.districtProfiles.length; i++) {
      assert.ok(analytics.districtProfiles[i - 1].riskScore >= analytics.districtProfiles[i].riskScore);
    }

    const proj = analytics.portfolioProjection;
    assert.equal(proj.portfolioEstates, 50);
    assert.equal(proj.annualPortfolioCallsProjected, 10800);
    assert.equal(
      proj.annualTotalCostAvoidanceHkd,
      proj.annualCallCenterSavingsHkd + proj.annualLitigationAndEscalationAvoidedHkd
    );
    assert.ok(proj.annualTotalCostAvoidanceHkd > 5_000_000);
    assert.ok(proj.annualAgentHoursSaved > 1000);
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

test('18. RFC-4180 CSV Compliance Audit Ledger Export neutralizes OWASP formula-injection payloads (=, +, -, @)', async () => {
  // Unit assertions on sanitizeCsvCell
  assert.equal(sanitizeCsvCell('=CMD|\' /C calc\'!A0'), "'=CMD|' /C calc'!A0");
  assert.equal(sanitizeCsvCell('+2+3*cmd'), "'+2+3*cmd");
  assert.equal(sanitizeCsvCell('-1+1'), "'-1+1");
  assert.equal(sanitizeCsvCell('@SUM(1+1)'), "'@SUM(1+1)");
  assert.equal(sanitizeCsvCell('  =HYPERLINK("http://evil")'), '"\'  =HYPERLINK(""http://evil"")"');
  assert.equal(sanitizeCsvCell('\t=1+1'), "'\t=1+1");
  assert.equal(sanitizeCsvCell('\r=1+1'), '"\'\r=1+1"');
  assert.equal(sanitizeCsvCell(-42), "'-42");
  assert.equal(sanitizeCsvCell('hello, "world"'), '"hello, ""world"""');

  const server = createCivicVoiceServer({ twilioAuthToken: '' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // Submit adversarial formula-injection payloads prefixed with =, +, -, @
    const adversarialUtterances = [
      '=CMD|\' /C calc\'!A0 深水埗六樓B室石屎爆開',
      '+2+3*cmd|\' /C calc\'!A0 旺角十二樓三號水喉爆裂',
      '-2+3 紅磡3樓防煙門阻塞',
      '@SUM(1+1) 觀塘走廊壞燈扶手甩咗',
    ];
    for (let i = 0; i < adversarialUtterances.length; i++) {
      const r = await fetch(`${base}/api/simulate-turn`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          callSid: `CA-CSV-INJ-${i}`,
          utterance: adversarialUtterances[i],
        }),
      });
      assert.equal(r.status, 200);
    }

    const csvRes = await fetch(`${base}/api/ledger/export.csv`);
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get('content-type') || '', /text\/csv/);
    assert.match(csvRes.headers.get('content-disposition') || '', /civicvoice-hk-audit-ledger\.csv/);
    assert.equal(csvRes.headers.get('x-content-type-options'), 'nosniff');

    const csvText = await csvRes.text();
    const rows = parseRfc4180Csv(csvText);
    assert.deepEqual(rows[0], [...CSV_AUDIT_HEADERS]);
    assert.ok(rows.length >= 6, 'Header + seed + 4 adversarial ledger rows expected');

    const transcriptIdx = CSV_AUDIT_HEADERS.indexOf('transcript');
    const chainVerifiedIdx = CSV_AUDIT_HEADERS.indexOf('chain_verified');
    const dataRows = rows.slice(1);

    // Every single cell across the entire CSV must be free of raw un-neutralized =, +, -, @, \t, \r prefixes!
    for (const r of dataRows) {
      assert.equal(r.length, CSV_AUDIT_HEADERS.length);
      assert.equal(r[chainVerifiedIdx], 'true');
      for (const cell of r) {
        assert.ok(
          !/^[\s]*[=+\-@]|^[\t\r]/.test(cell),
          `Formula-injection prefix leaked into CSV cell: ${JSON.stringify(cell)}`
        );
      }
    }

    // Confirm all 4 injected transcripts appear safely neutralized with leading apostrophe
    const transcripts = dataRows.map((r) => r[transcriptIdx]);
    assert.ok(transcripts.some((t) => t.startsWith("'=CMD")));
    assert.ok(transcripts.some((t) => t.startsWith("'+2+3*cmd")));
    assert.ok(transcripts.some((t) => t.startsWith("'-2+3")));
    assert.ok(transcripts.some((t) => t.startsWith("'@SUM(1+1)")));
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

const __testDir = path.dirname(fileURLToPath(import.meta.url));
const AUDIO_FILES = [
  'call_01_ceiling_spalling.mp3',
  'call_02_water_seepage_elec.mp3',
  'call_03_window_hinge_typhoon.mp3',
];

test('19. v4.5 Fish Audio Cantonese elder MP3 assets exist, are valid MPEG files & stream safely over /audio/*.mp3', async () => {
  const audioDir = path.join(__testDir, '..', 'public', 'audio');
  for (const name of AUDIO_FILES) {
    const filePath = path.join(audioDir, name);
    const stat = await fs.stat(filePath);
    assert.ok(stat.size > 50_000, `${name} should be substantial MP3 audio (>50KB), got ${stat.size}`);
    const head = await fs.readFile(filePath);
    const isId3 = head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33;
    const isMpegSync = head[0] === 0xff && (head[1] & 0xe0) === 0xe0;
    assert.ok(isId3 || isMpegSync, `${name} must have valid ID3/MPEG frame header`);
  }

  const server = createCivicVoiceServer({ twilioAuthToken: '' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const mp3Res = await fetch(`${base}/audio/call_01_ceiling_spalling.mp3`, {
      headers: { Range: 'bytes=0-1023' },
    });
    assert.equal(mp3Res.status, 206);
    assert.equal(mp3Res.headers.get('content-type'), 'audio/mpeg');
    assert.equal(mp3Res.headers.get('accept-ranges'), 'bytes');
    const chunk = await mp3Res.arrayBuffer();
    assert.equal(chunk.byteLength, 1024);

    // Path traversal guard
    const traversal = await fetch(`${base}/audio/..%2Findex.html`);
    assert.equal(traversal.status, 404);
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

test('20. v4.5 POST /api/triage routes all 3 real Cantonese elder transcripts accurately (Cap. 123 MBIS/MWIS, 999 & districts)', async () => {
  const server = createCivicVoiceServer({ twilioAuthToken: '' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const cases = [
      {
        utterance: '喂？姑娘你好呀，我係深水埗 B 座十二樓嘅陳婆婆。我屋企客廳天花啲石屎成塊剝落晒，見到入面生鏽鋼筋呀，好驚隨時跌落嚟砸親人！',
        expectedCode: 'MBIS-SPALL-01',
        expectedSeverity: 'HIGH',
        expectedDistrict: '深水埗',
        expectedCanonical: 'Sham Shui Po',
        expectedRef: /Cap\. 123/,
      },
      {
        utterance: '喂？唔該呀，我係土瓜灣舊唐樓四樓嘅李伯伯。我屋企電掣箱隔離嚴重滲水，啲水直接滴落個總掣度呀，好怕會跳掣火燭！',
        expectedCode: 'LIFE-SAFETY-999',
        expectedSeverity: 'CRITICAL_999',
        expectedDistrict: '土瓜灣',
        expectedCanonical: 'Hung Hom',
        expectedRef: /999.*Cap\. 344|999/,
      },
      {
        utterance: '你好呀姑娘，我係旺角八樓嘅何婆婆。我個廳度隻鋁窗啲拉釘鬆晒啦，今日打風吹到拍拍聲，好似就快跌落街咁！',
        expectedCode: 'MWIS-WINDOW-06',
        expectedSeverity: 'HIGH',
        expectedDistrict: '旺角',
        expectedCanonical: 'Mong Kok',
        expectedRef: /Cap\. 123.*MWIS/i,
      },
    ];

    for (const c of cases) {
      const res = await fetch(`${base}/api/triage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ utterance: c.utterance }),
      });
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.ok, true);
      assert.equal(data.code, c.expectedCode);
      assert.equal(data.severity, c.expectedSeverity);
      assert.equal(data.district, c.expectedDistrict);
      assert.equal(data.canonicalDistrict, c.expectedCanonical);
      assert.match(data.statutoryRef, c.expectedRef);
      assert.ok(data.smsReceipt, 'Triage should attach bilingual SMS receipt');
      assert.equal(data.ledgerIntegrity.valid, true);
    }

    // Printable Buildings Department Cap. 123 Emergency Dispatch Report (?autoprint=1)
    const ticketsJson = await (await fetch(`${base}/api/tickets`)).json();
    const firstId = ticketsJson.tickets[0].id;
    const printRes = await fetch(`${base}/api/tickets/${encodeURIComponent(firstId)}/notice?autoprint=1`);
    assert.equal(printRes.status, 200);
    const printHtml = await printRes.text();
    assert.match(printHtml, /Buildings Department Cap\. 123 Emergency Dispatch Report/);
    assert.match(printHtml, /window\.print\(\)/);
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

test('21. v4.5 UI wires Web Audio AnalyserNode, 3 Fish Audio clips, Live Mic SpeechRecognition & Printable BD Report', async () => {
  const html = await fs.readFile(path.join(__testDir, '..', 'public', 'index.html'), 'utf8');
  for (const name of AUDIO_FILES) {
    assert.ok(html.includes(`/audio/${name}`), `Missing audio clip reference: ${name}`);
  }
  assert.match(html, /AudioContext/);
  assert.match(html, /createAnalyser/);
  assert.match(html, /SpeechRecognition/);
  assert.match(html, /\/api\/triage/);
  assert.match(html, /接聽長者來電/);
  assert.match(html, /真人咪高峰實測/);
  assert.match(html, /列印屋宇署通報單/);
  assert.match(html, /\?autoprint=1/);
});

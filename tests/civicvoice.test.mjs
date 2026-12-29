import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import crypto from 'node:crypto';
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

test('12. Live HTTP /api/ledger/verify, /api/tickets KPIs, /api/simulate-interrupt & /health round-trip', async () => {
  const server = createCivicVoiceServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  try {
    const healthRes = await fetch(`http://127.0.0.1:${port}/health`);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.version, '2.0.0');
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
    assert.equal(ticketsJson.ledgerIntegrity.valid, true);
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

test('13. Security & DoS hardening: /twiml XML-escaping, security headers, HTTP 400 malformed JSON & HTTP 413 payload cap', async () => {
  const server = createCivicVoiceServer();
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
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

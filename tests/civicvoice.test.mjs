import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import crypto from 'node:crypto';
import { createCivicVoiceServer } from '../src/server.mjs';
import { buildConversationRelayTwiml, evaluateVoiceUtterance } from '../src/triage.mjs';
import { enhanceReplyWithByoLlm, buildGroundedSystemPrompt } from '../src/llm-bridge.mjs';
import { encodeWsTextFrame, decodeWsFrames } from '../src/ws-codec.mjs';

test('BYO-LLM bridge strictly bypasses external LLM on 999 emergencies and grounds non-emergencies', async () => {
  const sos = evaluateVoiceUtterance('救命！煤氣漏氣！');
  const sosOut = await enhanceReplyWithByoLlm({ utterance: '救命！煤氣漏氣！', triageResult: sos, geminiKey: 'fake-key-must-never-be-called' });
  assert.equal(sosOut.llmProvider, 'deterministic_999_hard_gate');

  const leak = evaluateVoiceUtterance('旺角天花滲水');
  const prompt = buildGroundedSystemPrompt(leak.ticket);
  assert.match(prompt, new RegExp(leak.ticket.id));
  const offOut = await enhanceReplyWithByoLlm({ utterance: '旺角天花滲水', triageResult: leak, geminiKey: '', openaiKey: '' });
  assert.equal(offOut.llmProvider, 'deterministic_offline');
});

test('Hard 999 life-safety gate triggers immediately for Cantonese gas leak', () => {
  const res = evaluateVoiceUtterance('救命呀！廚房聞到好大陣煤氣味！');
  assert.equal(res.action, 'escalate_999');
  assert.equal(res.ticket.severity, 'CRITICAL_999');
  assert.equal(res.ticket.escalatedTo999, true);
  assert.match(res.reply, /999/);
  assert.equal(res.ticket.sha256.length, 64);
});

test('Concrete spalling in English maps to Cap. 123 MBIS 24h SLA', () => {
  const res = evaluateVoiceUtterance('My flat in Wan Chai 5/F has concrete spalling with rusty rebar.');
  assert.equal(res.action, 'ticket_created');
  assert.equal(res.ticket.code, 'MBIS-SPALL-01');
  assert.equal(res.ticket.slaHours, 24);
  assert.match(res.ticket.statutoryRef, /Cap\. 123/);
});

test('TwiML generator outputs valid Twilio ConversationRelay XML', () => {
  const xml = buildConversationRelayTwiml({ wsUrl: 'wss://civicvoice.example.com/ws', lang: 'yue-Hant-HK' });
  assert.match(xml, /<ConversationRelay/);
  assert.match(xml, /wss:\/\/civicvoice\.example\.com\/ws/);
  assert.match(xml, /transcriptionLanguage="yue-Hant-HK"/);
});

test('End-to-end HTTP TwiML + live RFC 6455 Twilio ConversationRelay WebSocket session', async () => {
  const server = createCivicVoiceServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  try {
    // 1. Verify /twiml endpoint
    const twimlRes = await fetch(`http://127.0.0.1:${port}/twiml`, { method: 'POST' });
    assert.equal(twimlRes.status, 200);
    const twimlXml = await twimlRes.text();
    assert.match(twimlXml, /<ConversationRelay/);

    // 2. Verify live WebSocket ConversationRelay handshake + prompt -> text frame!
    const wsReply = await new Promise((resolve, reject) => {
      const sock = net.createConnection({ port, host: '127.0.0.1' }, () => {
        const key = crypto.randomBytes(16).toString('base64');
        sock.write(
          `GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
        );
      });
      let upgraded = false;
      let acc = Buffer.alloc(0);
      const timer = setTimeout(() => { sock.destroy(); reject(new Error('WS timeout')); }, 3000);
      sock.on('data', (chunk) => {
        if (!upgraded) {
          const str = chunk.toString('utf8');
          if (str.includes('101 Switching Protocols')) {
            upgraded = true;
            // Send Twilio setup + Cantonese water-seepage prompt frame
            sock.write(encodeWsTextFrame(JSON.stringify({ type: 'setup', callSid: 'CA-TEST-001' })));
            sock.write(encodeWsTextFrame(JSON.stringify({ type: 'prompt', voicePrompt: '旺角8樓C室天花漏水滲水好嚴重' })));
          }
          return;
        }
        acc = Buffer.concat([acc, chunk]);
        const { messages } = decodeWsFrames(acc);
        if (messages.length > 0 && messages[0].text) {
          clearTimeout(timer);
          sock.destroy();
          resolve(JSON.parse(messages[0].text));
        }
      });
      sock.on('error', (e) => { clearTimeout(timer); reject(e); });
    });

    assert.equal(wsReply.type, 'text');
    assert.equal(wsReply.last, true);
    assert.match(wsReply.token, /滲水/);

    // 3. Verify ticket was persisted in live ledger
    const tRes = await fetch(`http://127.0.0.1:${port}/api/tickets`);
    const tJson = await tRes.json();
    assert.ok(tJson.tickets.length >= 2);
    assert.equal(tJson.tickets[0].code, 'CAP344-LEAK-02');
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

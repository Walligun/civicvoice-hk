import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildConversationRelayTwiml, evaluateVoiceUtterance } from './triage.mjs';
import { enhanceReplyWithByoLlm } from './llm-bridge.mjs';
import { computeAcceptKey, decodeWsFrames, encodeWsTextFrame } from './ws-codec.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

export function createCivicVoiceServer() {
  const tickets = [
    {
      id: 'CV-SPALL-882A',
      createdAt: '2026-12-29T08:12:00.000Z',
      lang: 'zh-HK',
      severity: 'HIGH',
      code: 'MBIS-SPALL-01',
      category: '混凝土剝落／鋼筋外露風險',
      statutoryRef: 'Buildings Ordinance (Cap. 123) §26 / MBIS External Wall & Concrete Integrity',
      district: '深水埗',
      unit: '6樓B室',
      transcript: '姑娘你好，我深水埗6樓B室廚房天花有塊石屎剝落見埋生鏽鋼筋，好驚跌落嚟！',
      slaHours: 24,
      estRepairHkd: 4800,
      sha256: '4a9f2d8c61c39e14e8a4f0a9a32f11b77d21f801c600b0f82c1d90aa8f4311e2',
      escalatedTo999: false,
    },
  ];
  const liveLogs = [];

  async function readJsonBody(req) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    if (!raw) return {};
    try { return JSON.parse(raw); } catch { return { raw }; }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    if (url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, service: 'civicvoice-hk', tickets: tickets.length }));
    }

    // 1. Official Twilio Voice Webhook -> Returns <ConversationRelay> TwiML XML
    if (url.pathname === '/twiml' && (req.method === 'POST' || req.method === 'GET')) {
      const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3288';
      const proto = req.headers['x-forwarded-proto'] === 'https' ? 'wss' : 'ws';
      const lang = url.searchParams.get('lang') || 'yue-Hant-HK';
      const xml = buildConversationRelayTwiml({ wsUrl: `${proto}://${host}/ws`, lang });
      res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8' });
      return res.end(xml);
    }

    // 2. Judge Browser Phone Simulator / API Voice Turn
    if (url.pathname === '/api/simulate-turn' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const utterance = String(body.utterance || '').trim();
      if (!utterance) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'utterance is required' }));
      }
      const result = evaluateVoiceUtterance(utterance, { lang: body.lang });
      const enhanced = await enhanceReplyWithByoLlm({ utterance, triageResult: result });
      result.reply = enhanced.reply;
      result.llmProvider = enhanced.llmProvider;
      tickets.unshift(result.ticket);
      liveLogs.unshift({ ts: new Date().toISOString(), channel: 'simulator', utterance, action: result.action, llmProvider: enhanced.llmProvider, ticketId: result.ticket.id });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(result));
    }

    // 3. Optional Real Twilio Outbound Call Trigger (uses env TWILIO_ACCOUNT_SID/AUTH_TOKEN/FROM_NUMBER)
    if (url.pathname === '/api/outbound-call' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const to = String(body.to || '').trim();
      const sid = process.env.TWILIO_ACCOUNT_SID;
      const token = process.env.TWILIO_AUTH_TOKEN;
      const from = process.env.TWILIO_PHONE_NUMBER;
      const publicUrl = process.env.PUBLIC_BASE_URL;
      if (!sid || !token || !from || !publicUrl) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          mode: 'demo_dry_run',
          message: 'Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER & PUBLIC_BASE_URL to dial a live PSTN phone via Twilio REST API.',
          twimlPreviewUrl: `/twiml?lang=${encodeURIComponent(body.lang || 'yue-Hant-HK')}`,
          requestedTo: to || '+852-DEMO',
        }));
      }
      const auth = Buffer.from(`${sid}:${token}`).toString('base64');
      const form = new URLSearchParams({ To: to, From: from, Url: `${publicUrl.replace(/\/$/, '')}/twiml` });
      const twRes = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls.json`, {
        method: 'POST',
        headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      });
      const data = await twRes.json();
      res.writeHead(twRes.ok ? 200 : 502, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(data));
    }

    if (url.pathname === '/api/tickets' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ tickets, liveLogs: liveLogs.slice(0, 20) }));
    }

    // Serve static Dispatcher + Browser Voice Simulator UI
    const filePath = url.pathname === '/' ? path.join(PUBLIC_DIR, 'index.html') : path.join(PUBLIC_DIR, path.basename(url.pathname));
    try {
      const html = await fs.readFile(filePath, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    } catch {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Not found' }));
    }
  });

  // 4. Real Twilio ConversationRelay WebSocket Endpoint (ws://host/ws)
  server.on('upgrade', (req, socket) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = computeAcceptKey(key);
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );

    let buf = Buffer.alloc(0);
    const session = { callSid: 'unknown', lang: 'yue-Hant-HK' };

    socket.on('end', () => socket.end());
    socket.on('error', () => socket.destroy());
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const { messages, remaining } = decodeWsFrames(buf);
      buf = remaining;

      for (const msg of messages) {
        if (msg.opcode === 0x08) {
          socket.end();
          return;
        }
        if (msg.opcode !== 0x01 || !msg.text) continue;
        let ev;
        try { ev = JSON.parse(msg.text); } catch { continue; }

        if (ev.type === 'setup') {
          session.callSid = ev.callSid || 'CA-DEMO';
          liveLogs.unshift({ ts: new Date().toISOString(), channel: 'twilio_ws', event: 'setup', callSid: session.callSid });
        } else if (ev.type === 'prompt' && ev.voicePrompt) {
          const result = evaluateVoiceUtterance(ev.voicePrompt, session);
          tickets.unshift(result.ticket);
          enhanceReplyWithByoLlm({ utterance: ev.voicePrompt, triageResult: result }).then((enhanced) => {
            liveLogs.unshift({ ts: new Date().toISOString(), channel: 'twilio_ws', utterance: ev.voicePrompt, action: result.action, llmProvider: enhanced.llmProvider, ticketId: result.ticket.id });
            if (!socket.destroyed) {
              socket.write(encodeWsTextFrame(JSON.stringify({ type: 'text', token: enhanced.reply, last: true })));
            }
          });
        } else if (ev.type === 'dtmf') {
          const ack = ev.digit === '9'
            ? '已收到您按 9 字鍵！系統正立即轉駁至 999 緊急熱線及值班測量師。'
            : `已收到按鍵 ${ev.digit}，請繼續用廣東話或英文說明屋企安全情況。`;
          socket.write(encodeWsTextFrame(JSON.stringify({ type: 'text', token: ack, last: true })));
        } else if (ev.type === 'interrupt') {
          liveLogs.unshift({ ts: new Date().toISOString(), channel: 'twilio_ws', event: 'barge_in_interrupt', utteranceUntilInterrupt: ev.utteranceUntilInterrupt || '' });
        }
      }
    });
  });

  return server;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 3288);
  const server = createCivicVoiceServer();
  server.listen(port, () => {
    console.log(`CivicVoice HK (Twilio ConversationRelay Server) live on http://localhost:${port}`);
    console.log(`  TwiML Webhook: POST http://localhost:${port}/twiml`);
    console.log(`  WebSocket URL: ws://localhost:${port}/ws`);
  });
}

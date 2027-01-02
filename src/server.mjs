import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildConversationRelayTwiml, evaluateVoiceUtterance } from './triage.mjs';
import { enhanceReplyWithByoLlm } from './llm-bridge.mjs';
import { createConversationFsm, FSM_STATES } from './conversation-fsm.mjs';
import {
  assignContractorAndRoi,
  createAuditLedger,
  computeEnterpriseKpis,
  renderStatutoryNoticeHtml,
} from './dispatch-engine.mjs';
import {
  computeAcceptKey,
  decodeWsFrames,
  encodeWsTextFrame,
  encodeWsPongFrame,
  encodeWsCloseFrame,
} from './ws-codec.mjs';
import {
  getSignatureVerificationStatus,
  validateIncomingTwilioWebhook,
} from './twilio-security.mjs';
import {
  buildBilingualSmsReceipt,
  sendOptionalTwilioSms,
} from './cantonese-nlp.mjs';
import {
  computeEstateRiskAnalytics,
  exportAuditLedgerCsv,
} from './analytics-engine.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const AUDIO_DIR = path.join(PUBLIC_DIR, 'audio');
const MAX_BODY_BYTES = 262_144; // 256 KB HTTP DoS guard
const MAX_WS_BUFFER = 131_072; // 128 KB WebSocket partial-frame DoS guard
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
};

export function createCivicVoiceServer(options = {}) {
  const auditLedger = createAuditLedger();
  const triageLatenciesMs = [1.4];

  function getAuthToken() {
    return options.twilioAuthToken !== undefined ? options.twilioAuthToken : process.env.TWILIO_AUTH_TOKEN;
  }

  function getPublicBaseUrl() {
    return options.publicBaseUrl !== undefined ? options.publicBaseUrl : process.env.PUBLIC_BASE_URL;
  }

  const seedTicket = {
    id: 'CV-SPALL-882A',
    callSid: 'CA-SEED-882A',
    fsmState: FSM_STATES.DISPATCH_CONFIRMED,
    createdAt: '2026-12-29T08:12:00.000Z',
    lang: 'zh-HK',
    codeSwitched: false,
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
  };
  assignContractorAndRoi(seedTicket, { awaitingLocation: false });
  const genesisBlock = auditLedger.append({
    eventType: 'DISPATCH_CONFIRMED',
    ticketId: seedTicket.id,
    callSid: seedTicket.callSid,
    timestamp: seedTicket.createdAt,
    summary: {
      code: seedTicket.code,
      severity: seedTicket.severity,
      district: seedTicket.district,
      unit: seedTicket.unit,
      dispatchId: seedTicket.dispatch.dispatchId,
      contractor: seedTicket.dispatch.contractorNameEn,
      etaMinutes: seedTicket.dispatch.etaMinutes,
      estRepairHkd: seedTicket.estRepairHkd,
      savingsHkd: seedTicket.dispatch.roi.totalNetSavingsHkd,
      voiceSha256: seedTicket.sha256,
    },
  });
  seedTicket.ledgerBlockIndex = genesisBlock.index;
  seedTicket.ledgerEntryHash = genesisBlock.entryHash;
  seedTicket.smsReceipt = buildBilingualSmsReceipt(seedTicket);

  const tickets = [seedTicket];
  const liveLogs = [];

  const fsm = createConversationFsm({
    tickets,
    auditLedger,
    onLatencySample(ms) {
      triageLatenciesMs.push(ms);
      if (triageLatenciesMs.length > 200) triageLatenciesMs.shift();
    },
  });

  function getKpis() {
    return computeEnterpriseKpis({
      tickets,
      ledgerIntegrity: auditLedger.verify(),
      triageLatenciesMs,
    });
  }

  function sendJson(res, status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...SEC_HEADERS });
    return res.end(JSON.stringify(data));
  }

  async function readRawBody(req) {
    const chunks = [];
    let total = 0;
    for await (const c of req) {
      total += c.length;
      if (total > MAX_BODY_BYTES) {
        const err = new Error('Payload too large (max 256 KB)');
        err.statusCode = 413;
        throw err;
      }
      chunks.push(c);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  async function readJsonBody(req) {
    const raw = (await readRawBody(req)).trim();
    if (!raw) return {};
    try {
      return JSON.parse(raw);
    } catch {
      const err = new Error('Malformed JSON payload');
      err.statusCode = 400;
      throw err;
    }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    try {
      if (url.pathname === '/health') {
        const integrity = auditLedger.verify();
        return sendJson(res, 200, {
          ok: true,
          version: '4.5.0',
          service: 'civicvoice-hk',
          signatureVerificationMode: getSignatureVerificationStatus(getAuthToken()),
          tickets: tickets.length,
          ledgerVerified: integrity.valid,
          ledgerHeight: integrity.totalEntries,
        });
      }

      // 1. Official Twilio Voice Webhook -> Enforces HMAC-SHA1 X-Twilio-Signature when TWILIO_AUTH_TOKEN is set
      if (url.pathname === '/twiml' && (req.method === 'POST' || req.method === 'GET')) {
        const rawBody = req.method === 'POST' ? await readRawBody(req) : '';
        const sigCheck = validateIncomingTwilioWebhook({
          req,
          rawBody,
          authToken: getAuthToken(),
          publicBaseUrl: getPublicBaseUrl(),
        });
        if (!sigCheck.allowed) {
          liveLogs.unshift({
            ts: new Date().toISOString(),
            channel: 'twilio_webhook_security',
            event: 'signature_rejected',
            reason: sigCheck.reason,
          });
          return sendJson(res, sigCheck.statusCode || 403, {
            error: sigCheck.reason,
            signatureVerificationMode: sigCheck.mode,
          });
        }

        const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
        const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
        const pubUrl = String(getPublicBaseUrl() || '').trim();
        const host = forwardedHost || req.headers.host || 'localhost:3288';
        const proto =
          forwardedProto === 'https' || (!forwardedProto && pubUrl.startsWith('https://')) ? 'wss' : 'ws';
        const lang = url.searchParams.get('lang') || sigCheck.params?.lang || 'yue-Hant-HK';
        const xml = buildConversationRelayTwiml({ wsUrl: `${proto}://${host}/ws`, lang });
        res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8', ...SEC_HEADERS });
        return res.end(xml);
      }

      // 2a. Direct Deterministic Cantonese/English Triage API (v4.5: Fish Audio clips + Live Mic -> Cap. 123 / 999)
      if (url.pathname === '/api/triage' && req.method === 'POST') {
        const t0 = performance.now();
        const body = await readJsonBody(req);
        const utterance = String(body.utterance || body.transcript || '').trim();
        if (!utterance) {
          return sendJson(res, 400, { error: 'utterance is required' });
        }
        const callSid = String(body.callSid || `CA-TRIAGE-${crypto.randomBytes(3).toString('hex').toUpperCase()}`);
        const evaluated = evaluateVoiceUtterance(utterance, { lang: body.lang || 'zh-HK' });
        const triageLatencyMs = Number((performance.now() - t0).toFixed(2));
        triageLatenciesMs.push(triageLatencyMs);
        if (triageLatenciesMs.length > 200) triageLatenciesMs.shift();

        const ticket = evaluated.ticket;
        ticket.callSid = callSid;
        ticket.fsmState = ticket.escalatedTo999 ? FSM_STATES.EMERGENCY_999 : FSM_STATES.DISPATCH_CONFIRMED;
        const awaitingLocation = !evaluated.location?.hasDistrict && !evaluated.location?.hasUnit;
        assignContractorAndRoi(ticket, { awaitingLocation: ticket.escalatedTo999 ? false : awaitingLocation });

        if (!body.dryRun) {
          const block = auditLedger.append({
            eventType: ticket.escalatedTo999 ? 'EMERGENCY_999_ESCALATED' : 'DISPATCH_CONFIRMED',
            ticketId: ticket.id,
            callSid,
            summary: {
              code: ticket.code,
              severity: ticket.severity,
              district: ticket.district,
              unit: ticket.unit,
              dispatchId: ticket.dispatch.dispatchId,
              contractor: ticket.dispatch.contractorNameEn,
              etaMinutes: ticket.dispatch.etaMinutes,
              estRepairHkd: ticket.estRepairHkd,
              savingsHkd: ticket.dispatch.roi.totalNetSavingsHkd,
              voiceSha256: ticket.sha256,
              source: body.source || 'api_triage',
            },
          });
          ticket.ledgerBlockIndex = block.index;
          ticket.ledgerEntryHash = block.entryHash;
          ticket.smsReceipt = buildBilingualSmsReceipt(ticket);
          tickets.unshift(ticket);
        } else {
          ticket.smsReceipt = buildBilingualSmsReceipt(ticket);
        }

        const enhanced = await enhanceReplyWithByoLlm({ utterance, triageResult: evaluated });
        liveLogs.unshift({
          ts: new Date().toISOString(),
          channel: body.source || 'api_triage',
          callSid,
          fsmState: ticket.fsmState,
          utterance,
          action: evaluated.action,
          llmProvider: enhanced.llmProvider,
          ticketId: ticket.id,
        });

        return sendJson(res, 200, {
          ok: true,
          callSid,
          action: evaluated.action,
          severity: ticket.severity,
          code: ticket.code,
          category: ticket.category,
          statutoryRef: ticket.statutoryRef,
          district: ticket.district,
          canonicalDistrict: evaluated.location?.canonicalDistrict || '',
          unit: ticket.unit,
          lang: evaluated.lang,
          codeSwitched: Boolean(evaluated.nlp?.isCodeSwitched),
          matchedCodes: ticket.matchedCodes || [ticket.code],
          matchedSlang: evaluated.nlp?.matchedSlang || [],
          reply: enhanced.reply,
          llmProvider: enhanced.llmProvider,
          triageLatencyMs,
          ticket,
          smsReceipt: ticket.smsReceipt,
          kpis: getKpis(),
          ledgerIntegrity: auditLedger.verify(),
        });
      }

      // 2. Multi-Turn Phone Simulator / HTTP Fallback Turn Endpoint
      if (url.pathname === '/api/simulate-turn' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const callSid = body.callSid || `CA-SIM-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

        if (body.dtmf !== undefined && !body.utterance) {
          const dtmfRes = fsm.processDtmf(callSid, String(body.dtmf));
          liveLogs.unshift({
            ts: new Date().toISOString(),
            channel: 'http_simulator',
            callSid,
            event: 'dtmf',
            digit: String(body.dtmf),
            fsmState: dtmfRes.fsmState,
            ticketId: dtmfRes.ticket?.id || null,
          });
          return sendJson(res, 200, {
            ...dtmfRes,
            kpis: getKpis(),
            ledgerIntegrity: auditLedger.verify(),
          });
        }

        const utterance = String(body.utterance || '').trim();
        if (!utterance) {
          return sendJson(res, 400, { error: 'utterance is required' });
        }

        const result = fsm.processUtterance(callSid, utterance, { preferredLang: body.lang });
        const enhanced = await enhanceReplyWithByoLlm({ utterance, triageResult: result });
        result.reply = enhanced.reply;
        result.llmProvider = enhanced.llmProvider;

        liveLogs.unshift({
          ts: new Date().toISOString(),
          channel: 'http_simulator',
          callSid: result.callSid,
          fsmState: result.fsmState,
          utterance,
          action: result.action,
          llmProvider: enhanced.llmProvider,
          ticketId: result.ticket?.id || null,
        });

        return sendJson(res, 200, {
          ...result,
          kpis: getKpis(),
          ledgerIntegrity: auditLedger.verify(),
        });
      }

      // 3. Barge-In Interruption Endpoint (HTTP fallback when WS is disconnected)
      if (url.pathname === '/api/simulate-interrupt' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const callSid = body.callSid || 'CA-SIM-DEFAULT';
        const session = fsm.processInterrupt(callSid, {
          utteranceUntilInterrupt: body.utteranceUntilInterrupt || '',
          durationUntilInterruptMs: body.durationUntilInterruptMs || 0,
        });
        liveLogs.unshift({
          ts: new Date().toISOString(),
          channel: 'http_simulator',
          callSid,
          event: 'barge_in_interrupt',
          interruptCount: session.interruptCount,
        });
        return sendJson(res, 200, {
          ok: true,
          session,
          kpis: getKpis(),
          ledgerIntegrity: auditLedger.verify(),
        });
      }

      // 4. Optional Real Twilio Outbound Call Trigger
      if (url.pathname === '/api/outbound-call' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const to = String(body.to || '').trim();
        const sid = process.env.TWILIO_ACCOUNT_SID;
        const token = getAuthToken();
        const from = process.env.TWILIO_PHONE_NUMBER;
        const publicUrl = getPublicBaseUrl();
        if (!sid || !token || !from || !publicUrl) {
          return sendJson(res, 200, {
            mode: 'demo_dry_run',
            message:
              'Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER & PUBLIC_BASE_URL to dial a live PSTN phone via Twilio REST API.',
            twimlPreviewUrl: `/twiml?lang=${encodeURIComponent(body.lang || 'yue-Hant-HK')}`,
            requestedTo: to || '+852-DEMO',
          });
        }
        const auth = Buffer.from(`${sid}:${token}`).toString('base64');
        const form = new URLSearchParams({ To: to, From: from, Url: `${publicUrl.replace(/\/$/, '')}/twiml` });
        const twRes = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls.json`, {
          method: 'POST',
          headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: form.toString(),
        });
        const data = await twRes.json();
        return sendJson(res, twRes.ok ? 200 : 502, data);
      }

      // 5. Cryptographic Hash-Chained Audit Ledger Verifier Endpoint
      if (url.pathname === '/api/ledger/verify' && req.method === 'GET') {
        const integrity = auditLedger.verify();
        return sendJson(res, 200, { integrity, entries: auditLedger.getEntries() });
      }

      // 5b. RFC-4180 Formula-Injection-Safe CSV Compliance Audit Ledger Export (v3.0)
      if (url.pathname === '/api/ledger/export.csv' && req.method === 'GET') {
        const ledgerIntegrity = auditLedger.verify();
        const csv = exportAuditLedgerCsv({
          ledgerEntries: auditLedger.getEntries(),
          tickets,
          ledgerIntegrity,
        });
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="civicvoice-hk-audit-ledger.csv"',
          ...SEC_HEADERS,
        });
        return res.end(csv);
      }

      // 5c. Enterprise Estate-Risk Watchdog & 50-Estate Portfolio Analytics Endpoint (v3.0)
      if (url.pathname === '/api/analytics/estate-risk' && req.method === 'GET') {
        const portfolioEstates = Number(url.searchParams.get('estates') || 50);
        const analytics = computeEstateRiskAnalytics({ tickets, portfolioEstates });
        return sendJson(res, 200, analytics);
      }

      // 6. 1-Click Official Bilingual Statutory Inspection Notice Exporter (Cap. 123 / Cap. 344)
      const noticeMatch = url.pathname.match(/^\/api\/tickets\/([^/]+)\/notice$/);
      if (noticeMatch && req.method === 'GET') {
        let ticketId = '';
        try {
          ticketId = decodeURIComponent(noticeMatch[1]);
        } catch {
          ticketId = noticeMatch[1];
        }
        const ticket = tickets.find((t) => t.id === ticketId);
        if (!ticket) {
          return sendJson(res, 404, { error: `Ticket ${ticketId} not found` });
        }
        const autoPrint = url.searchParams.get('autoprint') === '1' || url.searchParams.get('print') === '1';
        const html = renderStatutoryNoticeHtml({
          ticket,
          ledgerEntry: auditLedger.findLatestForTicket(ticket.id),
          ledgerIntegrity: auditLedger.verify(),
          autoPrint,
        });
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          ...SEC_HEADERS,
        });
        return res.end(html);
      }

      // 6b. Optional Bilingual SMS/WhatsApp Dispatch Trigger Endpoint (v3.0)
      const smsMatch = url.pathname.match(/^\/api\/tickets\/([^/]+)\/send-sms$/);
      if (smsMatch && req.method === 'POST') {
        let ticketId = '';
        try {
          ticketId = decodeURIComponent(smsMatch[1]);
        } catch {
          ticketId = smsMatch[1];
        }
        const ticket = tickets.find((t) => t.id === ticketId);
        if (!ticket) {
          return sendJson(res, 404, { error: `Ticket ${ticketId} not found` });
        }
        const body = await readJsonBody(req);
        if (!ticket.smsReceipt) {
          ticket.smsReceipt = buildBilingualSmsReceipt(ticket);
        }
        const effectiveEnv =
          options.twilioAuthToken !== undefined
            ? { ...process.env, TWILIO_AUTH_TOKEN: options.twilioAuthToken }
            : process.env;
        const delivery = await sendOptionalTwilioSms({
          to: body.to,
          smsReceipt: ticket.smsReceipt,
          env: effectiveEnv,
        });
        return sendJson(res, 200, { ticketId: ticket.id, smsReceipt: ticket.smsReceipt, delivery });
      }

      // 7. Live Tickets, Enterprise KPIs, Estate-Risk Summary & Ledger Integrity Snapshot
      if (url.pathname === '/api/tickets' && req.method === 'GET') {
        const ledgerIntegrity = auditLedger.verify();
        return sendJson(res, 200, {
          tickets,
          liveLogs: liveLogs.slice(0, 30),
          kpis: computeEnterpriseKpis({ tickets, ledgerIntegrity, triageLatenciesMs }),
          estateRisk: computeEstateRiskAnalytics({ tickets, portfolioEstates: 50 }),
          signatureVerificationMode: getSignatureVerificationStatus(getAuthToken()),
          ledgerIntegrity,
        });
      }

      // 8a. Serve validated Fish Audio Cantonese MP3 assets with HTTP Range support (v4.5)
      if (url.pathname.startsWith('/audio/')) {
        let decodedPath = '';
        try {
          decodedPath = decodeURIComponent(url.pathname);
        } catch {
          return sendJson(res, 400, { error: 'Invalid audio path' });
        }
        if (decodedPath.includes('..') || !/^\/audio\/[a-zA-Z0-9._-]+\.mp3$/.test(decodedPath)) {
          return sendJson(res, 404, { error: 'Audio asset not found' });
        }
        const safeName = path.basename(decodedPath);
        const audioPath = path.join(AUDIO_DIR, safeName);
        if (!path.resolve(audioPath).startsWith(path.resolve(AUDIO_DIR) + path.sep)) {
          return sendJson(res, 404, { error: 'Audio asset not found' });
        }
        try {
          const data = await fs.readFile(audioPath);
          const total = data.length;
          const rangeHeader = req.headers.range;
          if (rangeHeader) {
            const m = String(rangeHeader).match(/bytes=(\d+)-(\d*)/);
            if (m) {
              const start = Number(m[1]);
              const end = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
              if (start >= 0 && start <= end && start < total) {
                res.writeHead(206, {
                  'Content-Type': 'audio/mpeg',
                  'Content-Range': `bytes ${start}-${end}/${total}`,
                  'Accept-Ranges': 'bytes',
                  'Content-Length': String(end - start + 1),
                  'Cache-Control': 'public, max-age=3600',
                  ...SEC_HEADERS,
                });
                return res.end(data.subarray(start, end + 1));
              }
            }
          }
          res.writeHead(200, {
            'Content-Type': 'audio/mpeg',
            'Accept-Ranges': 'bytes',
            'Content-Length': String(total),
            'Cache-Control': 'public, max-age=3600',
            ...SEC_HEADERS,
          });
          return res.end(data);
        } catch {
          return sendJson(res, 404, { error: 'Audio asset not found' });
        }
      }

      // 8. Serve static Dispatcher + Browser Voice Simulator UI
      const filePath =
        url.pathname === '/'
          ? path.join(PUBLIC_DIR, 'index.html')
          : path.join(PUBLIC_DIR, path.basename(url.pathname));
      try {
        const html = await fs.readFile(filePath, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...SEC_HEADERS });
        return res.end(html);
      } catch {
        return sendJson(res, 404, { error: 'Not found' });
      }
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { error: err.message || 'Bad Request' });
    }
  });

  // 9. Real Twilio ConversationRelay & Browser Native WebSocket Endpoint (ws://host/ws)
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
    let closed = false;
    let isSimulator = url.searchParams.get('client') === 'simulator';
    let currentCallSid = `CA-WS-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    let processingQueue = Promise.resolve();

    function safeWriteFrame(frameBuf) {
      if (!socket.destroyed && socket.writable) {
        socket.write(frameBuf);
      }
    }

    function emitSimulatorTelemetry(extra = {}) {
      if (!isSimulator) return;
      const snap = fsm.getSessionSnapshot(currentCallSid);
      safeWriteFrame(
        encodeWsTextFrame(
          JSON.stringify({
            type: 'session_state',
            callSid: currentCallSid,
            session: snap,
            kpis: getKpis(),
            ...extra,
          })
        )
      );
    }

    socket.on('end', () => socket.end());
    socket.on('error', () => socket.destroy());
    socket.on('data', (chunk) => {
      if (closed) return;
      if (buf.length + chunk.length > MAX_WS_BUFFER) {
        closed = true;
        buf = Buffer.alloc(0);
        safeWriteFrame(Buffer.from([0x88, 0x02, 0x03, 0xf1])); // RFC 6455 1009 Message Too Big
        socket.end();
        return;
      }
      buf = Buffer.concat([buf, chunk]);
      const { messages, remaining } = decodeWsFrames(buf);
      buf = remaining;

      for (const msg of messages) {
        if (msg.opcode === 0x08) {
          closed = true;
          safeWriteFrame(encodeWsCloseFrame());
          socket.end();
          return;
        }
        if (msg.opcode === 0x09) {
          // RFC 6455 §5.5.2/5.5.3: Reply to Ping (0x09) with Pong (0x0a) echoing exact payload
          safeWriteFrame(encodeWsPongFrame(msg.payload));
          continue;
        }
        if (msg.opcode !== 0x01 || !msg.text) continue;

        let ev;
        try {
          ev = JSON.parse(msg.text);
        } catch {
          continue;
        }

        processingQueue = processingQueue
          .then(async () => {
            if (ev.type === 'setup') {
              currentCallSid = ev.callSid || currentCallSid;
              if (ev.customParameters?.client === 'simulator') isSimulator = true;
              const session = fsm.startOrGetSession(currentCallSid, {
                lang: ev.transcriptionLanguage || ev.ttsLanguage || 'yue-Hant-HK',
                isBrowserSimulator: isSimulator,
              });
              liveLogs.unshift({
                ts: new Date().toISOString(),
                channel: 'twilio_ws',
                event: 'setup',
                callSid: session.callSid,
                fsmState: session.state,
              });
              emitSimulatorTelemetry({ event: 'setup' });
            } else if (ev.type === 'prompt' && ev.voicePrompt) {
              const result = fsm.processUtterance(currentCallSid, ev.voicePrompt, {
                preferredLang: ev.lang,
              });
              const enhanced = await enhanceReplyWithByoLlm({
                utterance: ev.voicePrompt,
                triageResult: result,
              });
              liveLogs.unshift({
                ts: new Date().toISOString(),
                channel: 'twilio_ws',
                callSid: currentCallSid,
                fsmState: result.fsmState,
                utterance: ev.voicePrompt,
                action: result.action,
                llmProvider: enhanced.llmProvider,
                ticketId: result.ticket?.id || null,
              });
              // Authentic Twilio ConversationRelay response frame
              safeWriteFrame(
                encodeWsTextFrame(
                  JSON.stringify({
                    type: 'text',
                    token: enhanced.reply,
                    last: true,
                  })
                )
              );
              emitSimulatorTelemetry({
                event: 'prompt_handled',
                action: result.action,
                fsmState: result.fsmState,
                lang: result.lang,
                triageLatencyMs: result.triageLatencyMs,
                llmProvider: enhanced.llmProvider,
                ticketId: result.ticket?.id || null,
                smsReceipt: result.smsReceipt || null,
              });
            } else if (ev.type === 'dtmf') {
              const dtmfRes = fsm.processDtmf(currentCallSid, String(ev.digit ?? ''));
              liveLogs.unshift({
                ts: new Date().toISOString(),
                channel: 'twilio_ws',
                callSid: currentCallSid,
                event: 'dtmf',
                digit: String(ev.digit ?? ''),
                fsmState: dtmfRes.fsmState,
                ticketId: dtmfRes.ticket?.id || null,
              });
              safeWriteFrame(
                encodeWsTextFrame(
                  JSON.stringify({
                    type: 'text',
                    token: dtmfRes.reply,
                    last: true,
                  })
                )
              );
              emitSimulatorTelemetry({
                event: 'dtmf_handled',
                action: dtmfRes.action,
                fsmState: dtmfRes.fsmState,
                lang: dtmfRes.lang,
                ticketId: dtmfRes.ticket?.id || null,
                smsReceipt: dtmfRes.smsReceipt || null,
              });
            } else if (ev.type === 'interrupt') {
              const snap = fsm.processInterrupt(currentCallSid, {
                utteranceUntilInterrupt: ev.utteranceUntilInterrupt || '',
                durationUntilInterruptMs: ev.durationUntilInterruptMs || 0,
              });
              liveLogs.unshift({
                ts: new Date().toISOString(),
                channel: 'twilio_ws',
                callSid: currentCallSid,
                event: 'barge_in_interrupt',
                interruptCount: snap.interruptCount,
                utteranceUntilInterrupt: ev.utteranceUntilInterrupt || '',
              });
              emitSimulatorTelemetry({
                event: 'interrupt_handled',
                fsmState: snap.state,
              });
            }
          })
          .catch(() => {
            // Keep socket alive across individual frame errors
          });
      }
    });
  });

  server.auditLedger = auditLedger;
  server.tickets = tickets;
  server.fsm = fsm;

  return server;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 3288);
  const server = createCivicVoiceServer();
  server.listen(port, () => {
    console.log(`CivicVoice HK v4.5 (Twilio ConversationRelay Server) live on http://localhost:${port}`);
    console.log(`  TwiML Webhook: POST http://localhost:${port}/twiml`);
    console.log(`  Direct Triage: POST http://localhost:${port}/api/triage`);
    console.log(`  WebSocket URL: ws://localhost:${port}/ws`);
    console.log(`  Estate Risk:   GET  http://localhost:${port}/api/analytics/estate-risk`);
    console.log(`  CSV Ledger:    GET  http://localhost:${port}/api/ledger/export.csv`);
  });
}

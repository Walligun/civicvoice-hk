/**
 * Multi-Turn Phone Conversation Finite State Machine (v3.0)
 * Per-callSid stateful voice concierge supporting:
 *  - GREETING -> DEFECT_INTAKE -> LOCATION_CLARIFY -> DISPATCH_CONFIRMED
 *  - Instant interruptible jump to EMERGENCY_999 on ANY turn (utterance or DTMF '9')
 *  - Mid-call Cantonese (zh-HK) <-> English (en-HK) language switching & code-switch tracking
 *  - Multi-turn follow-up slot-filling (district & floor/unit) updating the active ticket cleanly in-place
 *  - Automatic Bilingual Resident & Property-Manager SMS/WhatsApp Dispatch Receipt generation
 *  - Real Twilio ConversationRelay barge-in interruption tracking ({ type: "interrupt" })
 */
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import {
  detectLanguage,
  extractBuildingAndUnit,
  isEmergencyUtterance,
  matchDefectRule,
  computeTicketSha256,
} from './triage.mjs';
import { assignContractorAndRoi } from './dispatch-engine.mjs';
import { analyzeCantoneseUtterance, buildBilingualSmsReceipt } from './cantonese-nlp.mjs';

export const FSM_STATES = Object.freeze({
  GREETING: 'GREETING',
  DEFECT_INTAKE: 'DEFECT_INTAKE',
  LOCATION_CLARIFY: 'LOCATION_CLARIFY',
  DISPATCH_CONFIRMED: 'DISPATCH_CONFIRMED',
  EMERGENCY_999: 'EMERGENCY_999',
});

const PURE_GREETING_RE =
  /^(?:(?:喂|你好|您好|早晨|午安|哈囉|姑娘|先生|請問|唔該|聽唔聽到|hello|hi|hey|good\s*morning|good\s*afternoon|anyone\s*there|can\s*you\s*hear\s*me)[呀啊呢㗎囉嗎!\s,.?？。！、]*)+$/i;

function normalizeLangCode(lang = '') {
  const s = String(lang || '').toLowerCase();
  if (s.startsWith('en')) return 'en-HK';
  return 'zh-HK';
}

function computeMissingSlots(session) {
  const missing = [];
  if (!session.hasDistrict) missing.push('district');
  if (!session.hasUnit) missing.push('unit');
  return missing;
}

function buildLocationClarifyPrompt({ lang, ticket, missingSlots, rule, isFollowUp = false }) {
  const needDistrict = missingSlots.includes('district');
  const needUnit = missingSlots.includes('unit');

  if (lang === 'zh-HK') {
    const slotAsk =
      needDistrict && needUnit
        ? '請問您住喺邊一區、同埋幾樓邊個單位（例如：深水埗六樓B室）？'
        : needDistrict
          ? `我記低咗單位係 ${ticket.unit}，請問大廈喺香港邊一區（例如：深水埗、旺角、灣仔）？`
          : `收到${ticket.district}！請問係幾樓邊個單位（例如：六樓B室、十二樓三號或者天台）？`;
    if (isFollowUp) {
      return `${slotAsk} 講埋俾我知就可以即刻派嗰區嘅師傅出車（檔案編號 ${ticket.id}）。`;
    }
    return `婆婆／伯伯唔使擔心！我已經幫您就「${rule.zhName}」開咗檔案 ${ticket.id}。${slotAsk} 等我即刻指派當區註冊工程隊上門！`;
  }

  const slotAskEn =
    needDistrict && needUnit
      ? 'Could you tell me your district and floor or flat unit (for example, Sham Shui Po, 6/F Flat B)?'
      : needDistrict
        ? `I noted unit ${ticket.unit} — which Hong Kong district is your building in (e.g., Sham Shui Po, Mong Kok, Wan Chai)?`
        : `Got ${ticket.district}! Which floor or flat unit is affected (e.g., 6/F Flat B)?`;
  if (isFollowUp) {
    return `${slotAskEn} Once confirmed, I will dispatch your district crew under ticket ${ticket.id}.`;
  }
  return `I have opened ticket ${ticket.id} for ${rule.enName} (${rule.slaHours}h statutory SLA). ${slotAskEn}`;
}

function buildDispatchConfirmedReply({ lang, ticket, rule, updatedFromClarify = false }) {
  const d = ticket.dispatch;
  if (lang === 'zh-HK') {
    const prefix = updatedFromClarify
      ? `唔該晒！已更新檔案 ${ticket.id} 地址為「${ticket.district} · ${ticket.unit}」。`
      : `收到晒！已為「${ticket.district} · ${ticket.unit}」開立「${rule.zhName}」檔案 ${ticket.id}（防篡改雜湊已上鏈，雙語派單短訊已發出）。`;
    return `${prefix}系統已自動指派「${d.contractorNameZh}」（預計 ${d.etaMinutes} 分鐘內到場，法定 ${ticket.slaHours} 小時 SLA）。${rule.nextActionZh}`;
  }
  const prefixEn = updatedFromClarify
    ? `Thank you! Updated ticket ${ticket.id} with location ${ticket.district} (${ticket.unit}). `
    : `Got it! Logged ${rule.enName} at ${ticket.district} (${ticket.unit}) under ticket ${ticket.id} with a hash-chained receipt and bilingual SMS confirmation. `;
  return `${prefixEn}Auto-dispatched ${d.contractorNameEn} (ETA ${d.etaMinutes} mins, ${ticket.slaHours}h statutory SLA). ${rule.nextActionEn}`;
}

export function createConversationFsm({ tickets = [], auditLedger, onLatencySample } = {}) {
  const sessions = new Map();

  function snapshot(session) {
    return {
      callSid: session.callSid,
      state: session.state,
      stateHistory: [...session.stateHistory],
      turnCount: session.turnCount,
      lang: session.lang,
      languageSwitches: session.languageSwitches,
      codeSwitchedTurns: session.codeSwitchedTurns,
      interruptCount: session.interruptCount,
      lastInterrupt: session.lastInterrupt,
      activeTicketId: session.activeTicketId,
      knownDistrict: session.knownDistrict,
      knownUnit: session.knownUnit,
      missingSlots: computeMissingSlots(session),
    };
  }

  function transition(session, nextState) {
    const prev = session.state;
    session.state = nextState;
    if (session.stateHistory[session.stateHistory.length - 1] !== nextState) {
      session.stateHistory.push(nextState);
    }
    return prev;
  }

  function startOrGetSession(callSid, { lang = 'zh-HK', isBrowserSimulator = false } = {}) {
    const sid = String(callSid || `CA-SIM-${crypto.randomBytes(3).toString('hex').toUpperCase()}`);
    let session = sessions.get(sid);
    if (!session) {
      session = {
        callSid: sid,
        state: FSM_STATES.GREETING,
        stateHistory: [FSM_STATES.GREETING],
        turnCount: 0,
        lang: normalizeLangCode(lang),
        languageSwitches: 0,
        codeSwitchedTurns: 0,
        interruptCount: 0,
        lastInterrupt: null,
        activeTicketId: null,
        activeRule: null,
        knownDistrict: '',
        knownUnit: '',
        hasDistrict: false,
        hasUnit: false,
        clarifyAttempts: 0,
        isBrowserSimulator: Boolean(isBrowserSimulator),
      };
      sessions.set(sid, session);
    } else if (isBrowserSimulator) {
      session.isBrowserSimulator = true;
    }
    return session;
  }

  function triggerEmergency999(session, { transcriptText, lang, t0, isCodeSwitched = false }) {
    const prevState = transition(session, FSM_STATES.EMERGENCY_999);
    const timestamp = new Date().toISOString();
    const ticketId = `SOS-999-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const district = session.hasDistrict ? session.knownDistrict : 'Hong Kong Aging Tenement';
    const unit = session.hasUnit ? session.knownUnit : 'Pending confirmation';
    const sha256 = computeTicketSha256({
      id: ticketId,
      createdAt: timestamp,
      code: 'LIFE-SAFETY-999',
      district,
      unit,
      transcript: transcriptText,
    });

    const ticket = {
      id: ticketId,
      callSid: session.callSid,
      fsmState: FSM_STATES.EMERGENCY_999,
      createdAt: timestamp,
      lang,
      codeSwitched: Boolean(isCodeSwitched),
      severity: 'CRITICAL_999',
      code: 'LIFE-SAFETY-999',
      category: lang === 'zh-HK' ? '即時生命安全危機（氣體／火警／塌落／受困）' : 'CRITICAL LIFE-SAFETY EMERGENCY',
      statutoryRef: 'Immediate Hong Kong 999 Emergency Services Escalation (Zero AI Delay)',
      district,
      unit,
      transcript: transcriptText,
      slaHours: 0,
      estRepairHkd: 0,
      sha256,
      escalatedTo999: true,
    };

    assignContractorAndRoi(ticket, { awaitingLocation: false });

    if (auditLedger) {
      const block = auditLedger.append({
        eventType: 'EMERGENCY_999_ESCALATED',
        ticketId: ticket.id,
        callSid: session.callSid,
        timestamp,
        summary: {
          code: ticket.code,
          severity: ticket.severity,
          district: ticket.district,
          unit: ticket.unit,
          prevState,
          dispatchId: ticket.dispatch.dispatchId,
          savingsHkd: ticket.dispatch.roi.totalNetSavingsHkd,
          voiceSha256: ticket.sha256,
        },
      });
      ticket.ledgerBlockIndex = block.index;
      ticket.ledgerEntryHash = block.entryHash;
    }

    ticket.smsReceipt = buildBilingualSmsReceipt(ticket);

    tickets.unshift(ticket);
    session.activeTicketId = ticket.id;

    const locNoteZh = session.hasDistrict || session.hasUnit ? `（已附帶地址：${district} ${unit}）` : '';
    const locNoteEn = session.hasDistrict || session.hasUnit ? ` (Location attached: ${district}, ${unit})` : '';
    const reply =
      lang === 'zh-HK'
        ? `婆婆／伯伯請冷靜！系統偵測到即時生命危險，請立即離開現場到安全地方！我正即時為您直駁 999 緊急救援熱線並派遣屋苑緊急應變長到場${locNoteZh}，緊急編號 ${ticketId}。`
        : `Please stay calm and evacuate to a safe area immediately! We detected a life-safety hazard and are bridging straight to Hong Kong 999 emergency services plus your on-site warden${locNoteEn}. Reference ${ticketId}.`;

    const triageLatencyMs = Number((performance.now() - t0).toFixed(2));
    onLatencySample?.(triageLatencyMs);

    return {
      reply,
      ticket,
      smsReceipt: ticket.smsReceipt,
      action: 'escalate_999',
      lang,
      callSid: session.callSid,
      fsmState: session.state,
      prevState,
      stateHistory: [...session.stateHistory],
      missingSlots: computeMissingSlots(session),
      languageSwitches: session.languageSwitches,
      interruptCount: session.interruptCount,
      triageLatencyMs,
      session: snapshot(session),
    };
  }

  function processUtterance(callSid, utterance, { preferredLang } = {}) {
    const t0 = performance.now();
    const text = String(utterance || '').trim();
    const nlp = analyzeCantoneseUtterance(text);
    const session = startOrGetSession(callSid, { lang: preferredLang || 'zh-HK' });
    session.turnCount += 1;
    if (nlp.isCodeSwitched) {
      session.codeSwitchedTurns += 1;
    }

    // 1. Mid-call Cantonese <-> English language detection & switch tracking
    const detected = detectLanguage(text);
    if (detected && session.turnCount > 1 && detected !== session.lang) {
      session.languageSwitches += 1;
      session.lang = detected;
    } else if (detected) {
      session.lang = detected;
    } else if (preferredLang) {
      const normPref = normalizeLangCode(preferredLang);
      if (session.turnCount > 1 && normPref !== session.lang) session.languageSwitches += 1;
      session.lang = normPref;
    }
    const lang = session.lang;

    // 2. Opportunistically harvest district/unit slots on EVERY turn (protects 999 jumps too!)
    const loc = extractBuildingAndUnit(text);
    if (loc.hasDistrict) {
      session.knownDistrict = loc.district;
      session.hasDistrict = true;
    }
    if (loc.hasUnit) {
      session.knownUnit = loc.unit;
      session.hasUnit = true;
    }

    // 3. HARD PRIORITY 0: Instant interruptible jump to EMERGENCY_999 from ANY state!
    if (isEmergencyUtterance(text)) {
      return triggerEmergency999(session, {
        transcriptText: text,
        lang,
        t0,
        isCodeSwitched: nlp.isCodeSwitched,
      });
    }

    // 4. Pure greeting check-in on Turn 1 (GREETING -> DEFECT_INTAKE without premature ticket)
    const { rule, isSpecificDefect, matchedCodes } = matchDefectRule(text);
    if (
      session.state === FSM_STATES.GREETING &&
      !isSpecificDefect &&
      !loc.hasDistrict &&
      !loc.hasUnit &&
      PURE_GREETING_RE.test(text)
    ) {
      const prevState = transition(session, FSM_STATES.DEFECT_INTAKE);
      const reply =
        lang === 'zh-HK'
          ? '婆婆／伯伯您好，我聽得好清楚！唔使填表，請直接講廣東話、英文或中英夾雜話我知屋企有咩問題（例如天花滲水、石屎爆開、水喉爆裂或者防煙門阻塞）？'
          : 'Hello! I can hear you clearly. No forms needed — please tell me in English or Cantonese about the building defect (e.g. concrete spalling, water leak, blocked fire door, or lift/light fault).';
      const triageLatencyMs = Number((performance.now() - t0).toFixed(2));
      onLatencySample?.(triageLatencyMs);
      return {
        reply,
        ticket: null,
        smsReceipt: null,
        action: 'prompt_defect_intake',
        lang,
        callSid: session.callSid,
        fsmState: session.state,
        prevState,
        stateHistory: [...session.stateHistory],
        missingSlots: computeMissingSlots(session),
        languageSwitches: session.languageSwitches,
        interruptCount: session.interruptCount,
        triageLatencyMs,
        session: snapshot(session),
      };
    }

    // 5. Multi-turn slot-filling update when in LOCATION_CLARIFY with an active ticket!
    if (session.state === FSM_STATES.LOCATION_CLARIFY && session.activeTicketId) {
      const existingTicket = tickets.find((t) => t.id === session.activeTicketId);
      if (existingTicket) {
        const now = new Date().toISOString();
        // Upgrade defect classification if Turn 1 was generic and Turn 2 specifies a statutory defect
        if (existingTicket.code === 'GEN-CARE-05' && isSpecificDefect) {
          session.activeRule = rule;
          existingTicket.code = rule.code;
          existingTicket.severity = rule.severity;
          existingTicket.slaHours = rule.slaHours;
          existingTicket.statutoryRef = rule.statutoryRef;
          existingTicket.estRepairHkd = rule.unitCostHkd;
        }
        const activeRule = session.activeRule || rule;
        existingTicket.lang = lang;
        if (nlp.isCodeSwitched) existingTicket.codeSwitched = true;
        existingTicket.category = lang === 'zh-HK' ? activeRule.zhName : activeRule.enName;
        if (session.hasDistrict) existingTicket.district = session.knownDistrict;
        if (session.hasUnit) existingTicket.unit = session.knownUnit;
        existingTicket.transcript = `${existingTicket.transcript} | [Turn ${session.turnCount}] ${text}`;
        existingTicket.updatedAt = now;
        existingTicket.sha256 = computeTicketSha256({
          id: existingTicket.id,
          createdAt: existingTicket.createdAt,
          code: existingTicket.code,
          district: existingTicket.district,
          unit: existingTicket.unit,
          transcript: existingTicket.transcript,
        });

        const missingSlots = computeMissingSlots(session);
        session.clarifyAttempts += 1;

        if (missingSlots.length === 0 || session.clarifyAttempts >= 2) {
          if (!session.hasDistrict) existingTicket.district = 'Hong Kong Aging Tenement';
          if (!session.hasUnit) existingTicket.unit = 'Common Area / Unspecified Floor';

          const prevState = transition(session, FSM_STATES.DISPATCH_CONFIRMED);
          existingTicket.fsmState = FSM_STATES.DISPATCH_CONFIRMED;
          assignContractorAndRoi(existingTicket, { awaitingLocation: false });

          if (auditLedger) {
            const block = auditLedger.append({
              eventType: 'DISPATCH_CONFIRMED',
              ticketId: existingTicket.id,
              callSid: session.callSid,
              timestamp: now,
              summary: {
                code: existingTicket.code,
                severity: existingTicket.severity,
                district: existingTicket.district,
                unit: existingTicket.unit,
                dispatchId: existingTicket.dispatch.dispatchId,
                contractor: existingTicket.dispatch.contractorNameEn,
                etaMinutes: existingTicket.dispatch.etaMinutes,
                estRepairHkd: existingTicket.estRepairHkd,
                savingsHkd: existingTicket.dispatch.roi.totalNetSavingsHkd,
                voiceSha256: existingTicket.sha256,
              },
            });
            existingTicket.ledgerBlockIndex = block.index;
            existingTicket.ledgerEntryHash = block.entryHash;
          }

          existingTicket.smsReceipt = buildBilingualSmsReceipt(existingTicket);

          const reply = buildDispatchConfirmedReply({
            lang,
            ticket: existingTicket,
            rule: activeRule,
            updatedFromClarify: true,
          });
          const triageLatencyMs = Number((performance.now() - t0).toFixed(2));
          onLatencySample?.(triageLatencyMs);
          return {
            reply,
            ticket: existingTicket,
            smsReceipt: existingTicket.smsReceipt,
            ticketUpdated: true,
            action: 'dispatch_confirmed',
            lang,
            callSid: session.callSid,
            fsmState: session.state,
            prevState,
            stateHistory: [...session.stateHistory],
            missingSlots: [],
            languageSwitches: session.languageSwitches,
            interruptCount: session.interruptCount,
            triageLatencyMs,
            session: snapshot(session),
          };
        }

        // Still missing 1 slot after first partial clarification
        assignContractorAndRoi(existingTicket, { awaitingLocation: true });
        if (auditLedger) {
          const block = auditLedger.append({
            eventType: 'LOCATION_CLARIFIED',
            ticketId: existingTicket.id,
            callSid: session.callSid,
            timestamp: now,
            summary: {
              code: existingTicket.code,
              district: existingTicket.district,
              unit: existingTicket.unit,
              missingSlots,
              voiceSha256: existingTicket.sha256,
            },
          });
          existingTicket.ledgerBlockIndex = block.index;
          existingTicket.ledgerEntryHash = block.entryHash;
        }

        const reply = buildLocationClarifyPrompt({
          lang,
          ticket: existingTicket,
          missingSlots,
          rule: activeRule,
          isFollowUp: true,
        });
        const triageLatencyMs = Number((performance.now() - t0).toFixed(2));
        onLatencySample?.(triageLatencyMs);
        return {
          reply,
          ticket: existingTicket,
          smsReceipt: null,
          ticketUpdated: true,
          action: 'awaiting_location_slot',
          lang,
          callSid: session.callSid,
          fsmState: session.state,
          prevState: FSM_STATES.LOCATION_CLARIFY,
          stateHistory: [...session.stateHistory],
          missingSlots,
          languageSwitches: session.languageSwitches,
          interruptCount: session.interruptCount,
          triageLatencyMs,
          session: snapshot(session),
        };
      }
    }

    // 6. Standard Defect Intake (from GREETING, DEFECT_INTAKE, or new issue after DISPATCH_CONFIRMED)
    const prevBeforeIntake = session.state;
    transition(session, FSM_STATES.DEFECT_INTAKE);
    session.activeRule = rule;

    const timestamp = new Date().toISOString();
    const ticketId = `CV-${rule.code.split('-')[1]}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const district = session.hasDistrict ? session.knownDistrict : 'Pending confirmation';
    const unit = session.hasUnit ? session.knownUnit : 'Pending confirmation';
    const sha256 = computeTicketSha256({
      id: ticketId,
      createdAt: timestamp,
      code: rule.code,
      district,
      unit,
      transcript: text,
    });

    const missingSlots = computeMissingSlots(session);
    const hasCompleteLocation = missingSlots.length === 0;
    transition(session, hasCompleteLocation ? FSM_STATES.DISPATCH_CONFIRMED : FSM_STATES.LOCATION_CLARIFY);

    const ticket = {
      id: ticketId,
      callSid: session.callSid,
      fsmState: session.state,
      createdAt: timestamp,
      lang,
      codeSwitched: nlp.isCodeSwitched,
      matchedCodes: matchedCodes.length > 0 ? matchedCodes : [rule.code],
      severity: rule.severity,
      code: rule.code,
      category: lang === 'zh-HK' ? rule.zhName : rule.enName,
      statutoryRef: rule.statutoryRef,
      district,
      unit,
      transcript: text,
      slaHours: rule.slaHours,
      estRepairHkd: rule.unitCostHkd,
      sha256,
      escalatedTo999: false,
    };

    assignContractorAndRoi(ticket, { awaitingLocation: !hasCompleteLocation });

    if (auditLedger) {
      const block = auditLedger.append({
        eventType: hasCompleteLocation ? 'DISPATCH_CONFIRMED' : 'TICKET_CREATED',
        ticketId: ticket.id,
        callSid: session.callSid,
        timestamp,
        summary: {
          code: ticket.code,
          severity: ticket.severity,
          district: ticket.district,
          unit: ticket.unit,
          fsmState: session.state,
          dispatchId: ticket.dispatch.dispatchId,
          contractor: ticket.dispatch.contractorNameEn,
          etaMinutes: ticket.dispatch.etaMinutes,
          estRepairHkd: ticket.estRepairHkd,
          savingsHkd: ticket.dispatch.roi.totalNetSavingsHkd,
          voiceSha256: ticket.sha256,
        },
      });
      ticket.ledgerBlockIndex = block.index;
      ticket.ledgerEntryHash = block.entryHash;
    }

    if (hasCompleteLocation) {
      ticket.smsReceipt = buildBilingualSmsReceipt(ticket);
    }

    tickets.unshift(ticket);
    session.activeTicketId = ticket.id;
    session.clarifyAttempts = hasCompleteLocation ? 0 : 1;

    const reply = hasCompleteLocation
      ? buildDispatchConfirmedReply({ lang, ticket, rule, updatedFromClarify: false })
      : buildLocationClarifyPrompt({ lang, ticket, missingSlots, rule, isFollowUp: false });

    const triageLatencyMs = Number((performance.now() - t0).toFixed(2));
    onLatencySample?.(triageLatencyMs);

    return {
      reply,
      ticket,
      smsReceipt: ticket.smsReceipt || null,
      ticketUpdated: false,
      action: hasCompleteLocation ? 'ticket_created' : 'awaiting_location_slot',
      lang,
      callSid: session.callSid,
      fsmState: session.state,
      prevState: prevBeforeIntake,
      stateHistory: [...session.stateHistory],
      missingSlots,
      languageSwitches: session.languageSwitches,
      interruptCount: session.interruptCount,
      triageLatencyMs,
      session: snapshot(session),
    };
  }

  function processDtmf(callSid, digit) {
    const t0 = performance.now();
    const d = String(digit || '').trim();
    const session = startOrGetSession(callSid);

    if (d === '9') {
      return triggerEmergency999(session, {
        transcriptText: '[DTMF 9 Pressed] Instant Elderly 999 Emergency Keypad Override',
        lang: session.lang,
        t0,
      });
    }

    if (d === '1' || d === '2') {
      const targetLang = d === '1' ? 'zh-HK' : 'en-HK';
      if (session.lang !== targetLang) {
        session.languageSwitches += 1;
        session.lang = targetLang;
      }
      const reply =
        targetLang === 'zh-HK'
          ? '已切換至廣東話語音模式，請直接講出屋企安全情況或單位地址。'
          : 'Switched to English voice mode. Please describe your building safety issue or flat address.';
      return {
        reply,
        ticket: null,
        smsReceipt: null,
        action: 'language_switched',
        lang: session.lang,
        callSid: session.callSid,
        fsmState: session.state,
        stateHistory: [...session.stateHistory],
        missingSlots: computeMissingSlots(session),
        languageSwitches: session.languageSwitches,
        interruptCount: session.interruptCount,
        triageLatencyMs: Number((performance.now() - t0).toFixed(2)),
        session: snapshot(session),
      };
    }

    const reply =
      session.lang === 'zh-HK'
        ? `已收到按鍵 ${d}。如需緊急 999 救援請按 9 字，或直接開聲講出樓宇問題。`
        : `Received keypad ${d}. Press 9 for immediate 999 emergency override, or speak naturally.`;
    return {
      reply,
      ticket: null,
      smsReceipt: null,
      action: 'dtmf_ack',
      lang: session.lang,
      callSid: session.callSid,
      fsmState: session.state,
      stateHistory: [...session.stateHistory],
      missingSlots: computeMissingSlots(session),
      languageSwitches: session.languageSwitches,
      interruptCount: session.interruptCount,
      triageLatencyMs: Number((performance.now() - t0).toFixed(2)),
      session: snapshot(session),
    };
  }

  function processInterrupt(callSid, { utteranceUntilInterrupt = '', durationUntilInterruptMs = 0 } = {}) {
    const session = startOrGetSession(callSid);
    const ts = new Date().toISOString();
    session.interruptCount += 1;
    session.lastInterrupt = {
      ts,
      utteranceUntilInterrupt: String(utteranceUntilInterrupt || '').slice(0, 240),
      durationUntilInterruptMs: Number(durationUntilInterruptMs || 0),
      stateAtInterrupt: session.state,
    };

    if (auditLedger) {
      auditLedger.append({
        eventType: 'BARGE_IN_INTERRUPT',
        ticketId: session.activeTicketId || 'ACTIVE-CALL',
        callSid: session.callSid,
        timestamp: ts,
        summary: {
          interruptCount: session.interruptCount,
          stateAtInterrupt: session.state,
          durationUntilInterruptMs: session.lastInterrupt.durationUntilInterruptMs,
          utteranceUntilInterrupt: session.lastInterrupt.utteranceUntilInterrupt,
        },
      });
    }

    return snapshot(session);
  }

  function getSessionSnapshot(callSid) {
    const s = sessions.get(String(callSid || ''));
    return s ? snapshot(s) : null;
  }

  return {
    startOrGetSession,
    processUtterance,
    processDtmf,
    processInterrupt,
    getSessionSnapshot,
  };
}

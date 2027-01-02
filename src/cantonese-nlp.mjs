/**
 * Hong Kong Elderly Cantonese-English Code-Switch NLP &
 * Bilingual Resident / Property-Manager SMS Dispatch Receipt Engine (v3.0)
 *
 * Capabilities:
 *  1. Converts authentic spoken Cantonese Chinese numerals before floor/room counters
 *     (`六樓B室` -> `6樓B室`, `十二樓三號` -> `12樓3號`, `廿五樓A室` -> `25樓A室`, `三零四室` -> `304室`)
 *     and recognizes HK building levels (`天台`, `地舖`, `閣樓`, `平台`, `地下大堂`, `6/F B 室`).
 *  2. Normalizes colloquial Hong Kong elderly defect & life-safety slang (`石屎爆開`, `水喉爆裂`,
 *     `𨋢困人`, `火燭濃煙`, `跳掣漏電`, `爆水喉`, `甩石屎`, `防煙門閂唔埋`) and mixed Cantonese-English
 *     code-switched utterances (`深水埗 6/F B 室 ceiling water seepage 見到 rusty rebar`).
 *  3. Generates Bilingual (Traditional Chinese + English) SMS/WhatsApp Dispatch Confirmations
 *     with Ticket ID, Contractor License, ETA, Statutory Cap. 123/344/572/618 reference, and
 *     SHA-256 ledger receipt prefix, plus optional live Twilio REST Messaging API hook.
 */

const CN_DIGITS = Object.freeze({
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  兩: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
});

/**
 * Converts Cantonese / Traditional Chinese numerals (0–999 or digit-by-digit room numbers)
 * into Arabic digits. Returns original string if unparseable.
 */
export function chineseNumeralToArabic(raw = '') {
  const s = String(raw || '').trim();
  if (!s) return s;

  // Digit-by-digit room notation (e.g. "三零四" -> "304", "一零八" -> "108")
  if (s.length >= 2 && !/[十廿卅百]/.test(s) && [...s].every((ch) => ch in CN_DIGITS)) {
    return [...s].map((ch) => String(CN_DIGITS[ch])).join('');
  }

  if (s.length === 1 && s in CN_DIGITS) {
    return String(CN_DIGITS[s]);
  }

  // Cantonese shorthand 廿 (20..29) and 卅 (30..39)
  if (s === '廿') return '20';
  if (s.startsWith('廿') && s.length === 2 && s[1] in CN_DIGITS) {
    return String(20 + CN_DIGITS[s[1]]);
  }
  if (s === '卅') return '30';
  if (s.startsWith('卅') && s.length === 2 && s[1] in CN_DIGITS) {
    return String(30 + CN_DIGITS[s[1]]);
  }

  // Standard tens / hundreds (e.g. "十" -> 10, "十二" -> 12, "二十" -> 20, "三十五" -> 35)
  let total = 0;
  let current = 0;
  for (const ch of s) {
    if (ch in CN_DIGITS) {
      current = CN_DIGITS[ch];
    } else if (ch === '百') {
      total += (current || 1) * 100;
      current = 0;
    } else if (ch === '十') {
      total += (current || 1) * 10;
      current = 0;
    } else {
      return s;
    }
  }
  total += current;
  return String(total);
}

/**
 * Colloquial Hong Kong Elderly Slang Dictionary -> Canonical Triage Hints
 */
const COLLOQUIAL_SLANG_RULES = [
  {
    id: 'SLANG_LIFT_TRAPPED_999',
    pattern: /𨋢困人|電梯困人|升降機困人|困住喺𨋢|有人困喺𨋢|困𨋢/i,
    canonicalTag: '困𨋢 999_LIFT_TRAPPED',
    categoryHint: 'LIFE-SAFETY-999',
  },
  {
    id: 'SLANG_FIRE_SMOKE_999',
    pattern: /火燭濃煙|火燭|好大陣煙|出濃煙|電箱冒煙|掣房冒煙/i,
    canonicalTag: '火燭濃煙 999_FIRE_SMOKE',
    categoryHint: 'LIFE-SAFETY-999',
  },
  {
    id: 'SLANG_ELECTRIC_LEAK_999',
    pattern: /跳掣漏電|電箱出火花|插蘇出火花|電掣漏電|觸電火花/i,
    canonicalTag: '漏電觸電 999_ELECTRICAL_HAZARD',
    categoryHint: 'LIFE-SAFETY-999',
  },
  {
    id: 'SLANG_PIPE_BURST_344',
    pattern: /水喉爆裂|水管爆裂|爆水喉|爆水管|鹹水喉爆|食水喉爆|水喉噴水/i,
    canonicalTag: '水喉漏水滲水 CAP344_PIPE_BURST',
    categoryHint: 'CAP344-LEAK-02',
  },
  {
    id: 'SLANG_CONCRETE_SPALL_123',
    pattern: /石屎爆開|石屎爆裂|甩石屎|批盪跌落|批盪甩咗|見晒鐵|鋼筋外露|生鏽鋼筋/i,
    canonicalTag: '石屎剝落鋼筋 MBIS_SPALLING',
    categoryHint: 'MBIS-SPALL-01',
  },
  {
    id: 'SLANG_LOOSE_WINDOW_123',
    pattern: /鋁窗.{0,6}(?:拉釘|窗鉸).{0,4}鬆|鋁窗鬆|窗鉸鬆|拉釘鬆晒|隻窗.{0,8}跌落街|拍拍聲/i,
    canonicalTag: '鋁窗拉釘鬆脫 MWIS_WINDOW',
    categoryHint: 'MWIS-WINDOW-06',
  },
  {
    id: 'SLANG_ELEC_SEEP_999',
    pattern: /電掣箱.{0,10}滲水|滴落.{0,6}總掣|總掣.{0,6}(?:滴水|滲水|漏水)/i,
    canonicalTag: '漏電 火燭 999_ELECTRICAL_HAZARD CAP344_PIPE_BURST',
    categoryHint: 'LIFE-SAFETY-999',
  },
  {
    id: 'SLANG_FIRE_DOOR_572',
    pattern: /防煙門閂唔埋|走火通道塞住|後樓梯塞滿|防煙門頂住/i,
    canonicalTag: '防煙門走火通道雜物阻塞 CAP572_FIRE_EXIT',
    categoryHint: 'FIRE-EXIT-03',
  },
  {
    id: 'SLANG_COMMON_DARK_618',
    pattern: /走廊黑媽媽|樓梯燈唔著|扶手甩咗|壞𨋢停咗/i,
    canonicalTag: '走廊壞燈扶手升降機故障 CAP618_COMMON',
    categoryHint: 'LIFT-COMMON-04',
  },
];

/**
 * Normalizes spoken Chinese floor/flat numbers before HK unit counters (`樓`, `層`, `號`, `室`, `座`).
 * Example: "六樓B室" -> "6樓B室", "十二樓三號" -> "12樓3號"
 */
export function normalizeSpokenCantoneseFloors(text = '') {
  return String(text || '').replace(
    /([零〇一二兩三四五六七八九十廿卅百]{1,5})(?=\s*(?:樓|層|號|室|座))/g,
    (match) => chineseNumeralToArabic(match)
  );
}

/**
 * Full Cantonese-English Code-Switch & Elderly Slang Analyzer
 */
export function analyzeCantoneseUtterance(utterance = '') {
  const originalText = String(utterance || '').trim();
  const floorNormalizedText = normalizeSpokenCantoneseFloors(originalText);

  const hasChinese = /[\u4e00-\u9fff]/.test(originalText);
  // Strip bare floor/unit tokens like "6/F", "G/F", "R/F", "Flat B", "Unit A" before testing for lexical English code-switching
  const strippedUnits = originalText
    .replace(/\b(?:\d{1,2}|G|R|M)\/F\b/gi, ' ')
    .replace(/\b(?:Flat|Unit|Room)\s+[0-9A-Z]+\b/gi, ' ');
  const englishWords = strippedUnits.match(/[a-zA-Z]{3,}/g) || [];
  const isCodeSwitched = hasChinese && englishWords.length > 0;

  const matchedSlang = [];
  const semanticAnnotations = [];
  for (const rule of COLLOQUIAL_SLANG_RULES) {
    if (rule.pattern.test(floorNormalizedText)) {
      matchedSlang.push(rule.id);
      semanticAnnotations.push(rule.canonicalTag);
    }
  }

  // Build normalized text for triage matching: strip ambiguous "爆裂" from "水喉爆裂"/"水管爆裂"
  // so water-pipe bursts route deterministically to CAP344-LEAK-02 rather than concrete spalling.
  const disambiguated = floorNormalizedText.replace(/(水喉|水管)爆裂/g, '$1漏水');
  const normalizedText =
    semanticAnnotations.length > 0 ? `${disambiguated} [${semanticAnnotations.join(' ')}]` : disambiguated;

  return {
    originalText,
    floorNormalizedText,
    normalizedText,
    hasChinese,
    englishTerms: englishWords,
    isCodeSwitched,
    matchedSlang,
  };
}

export function extractShortOrdinanceTag(statutoryRef = '', code = '') {
  const ref = String(statutoryRef || '');
  const capMatch = ref.match(/Cap\.\s*\d+/i);
  if (capMatch) return capMatch[0];
  if (code === 'LIFE-SAFETY-999') return 'HK 999 Emergency';
  return 'HK Building Care';
}

/**
 * Generates a Bilingual (Traditional Chinese + English) Resident & Property-Manager
 * SMS / WhatsApp Dispatch Confirmation Receipt attached to every confirmed dispatch.
 */
export function buildBilingualSmsReceipt(ticket, { env = process.env } = {}) {
  if (!ticket) return null;
  const d = ticket.dispatch || {};
  const shortCap = extractShortOrdinanceTag(ticket.statutoryRef, ticket.code);
  const fullHash = String(ticket.ledgerEntryHash || ticket.sha256 || '').trim();
  const ledgerReceiptPrefix = fullHash ? fullHash.slice(0, 16) : '0000000000000000';
  const regLicense = d.regLicense || 'BD-REGISTERED';
  const etaMinutes = d.etaMinutes ?? 30;
  const locationLabel = `${ticket.district || 'HK'} · ${ticket.unit || 'Confirmed Unit'}`;

  const hasTwilioSmsCreds = Boolean(
    env?.TWILIO_ACCOUNT_SID && env?.TWILIO_AUTH_TOKEN && env?.TWILIO_PHONE_NUMBER
  );
  const deliveryMode = hasTwilioSmsCreds ? 'twilio_rest_ready' : 'dry_run_simulated';

  const residentMessageZh = ticket.escalatedTo999
    ? `【安居聲線 CivicVoice HK 緊急確認】檔案 ${ticket.id}（${locationLabel}）：已直駁香港 999 緊急救援並派遣駐場應變專隊（牌照 ${regLicense}，預計 ${etaMinutes} 分鐘到場）。法例參考：${shortCap}｜防篡改憑證：#${ledgerReceiptPrefix}`
    : `【安居聲線 CivicVoice HK 派單確認】檔案 ${ticket.id}（${locationLabel}）：已指派註冊工程隊（牌照 ${regLicense}），預計 ${etaMinutes} 分鐘內到場跟進（${shortCap} 法定 ${ticket.slaHours}h SLA）。防篡改帳本憑證：#${ledgerReceiptPrefix}`;

  const managerMessageEn = ticket.escalatedTo999
    ? `[CivicVoice HK SOS Dispatch] Ticket ${ticket.id} @ ${locationLabel}: Bridged to HK 999 + Warden (${regLicense}, ETA ${etaMinutes}m). Ref: ${shortCap} | SHA-256 Ledger: #${ledgerReceiptPrefix}`
    : `[CivicVoice HK PM Dispatch] Ticket ${ticket.id} @ ${locationLabel}: Crew ${d.dispatchId || 'ASSIGNED'} (${regLicense}) en route, ETA ${etaMinutes}m (${shortCap}, ${ticket.slaHours}h SLA). SHA-256 Ledger: #${ledgerReceiptPrefix}`;

  return {
    receiptId: `SMS-${ticket.id}`,
    generatedAt: new Date().toISOString(),
    channel: 'SMS_WHATSAPP_BILINGUAL',
    deliveryMode,
    ticketId: ticket.id,
    dispatchId: d.dispatchId || null,
    contractorLicense: regLicense,
    etaMinutes,
    statutoryShortRef: shortCap,
    statutoryRef: ticket.statutoryRef,
    ledgerReceiptPrefix,
    residentMessageZh,
    managerMessageEn,
    combinedBody: `${residentMessageZh}\n---\n${managerMessageEn}`,
  };
}

/**
 * Optional Live Twilio REST Messaging API Dispatcher (falls back cleanly to dry-run when unset).
 */
export async function sendOptionalTwilioSms({ to, smsReceipt, env = process.env } = {}) {
  if (!smsReceipt) {
    return { ok: false, mode: 'missing_receipt', error: 'smsReceipt is required' };
  }
  const sid = env?.TWILIO_ACCOUNT_SID;
  const token = env?.TWILIO_AUTH_TOKEN;
  const from = env?.TWILIO_PHONE_NUMBER;
  const recipient = String(to || env?.RESIDENT_SMS_TO || '').trim();

  if (!sid || !token || !from || !recipient) {
    return {
      ok: true,
      mode: 'dry_run_simulated',
      to: recipient || '+852-ELDERLY-DEMO',
      receiptId: smsReceipt.receiptId,
      body: smsReceipt.combinedBody,
    };
  }

  const auth = Buffer.from(`${sid}:${token}`).toString('base64');
  const form = new URLSearchParams({
    To: recipient,
    From: from,
    Body: smsReceipt.combinedBody,
  });
  const twRes = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${auth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
  });
  const payload = await twRes.json();
  return {
    ok: twRes.ok,
    mode: 'twilio_rest_live',
    status: twRes.status,
    messageSid: payload.sid || null,
    receiptId: smsReceipt.receiptId,
  };
}

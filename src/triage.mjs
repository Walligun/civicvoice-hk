/**
 * Deterministic Hong Kong Building-Safety & Emergency Triage Engine (v3.0)
 * Zero-hallucination safety escalation (Cap. 123 MBIS + 999 Life-Safety Gate)
 * Supports Cantonese (yue-Hant-HK), English, and Cantonese-English code-switched calls
 * with spoken Chinese floor/unit normalization via Twilio ConversationRelay.
 */
import crypto from 'node:crypto';
import { analyzeCantoneseUtterance } from './cantonese-nlp.mjs';

export const EMERGENCY_PATTERNS = [
  /gas\s*leak|smell\s*gas|煤氣|石油氣|漏氣/i,
  /fire|smoke|burning|火燭|著火|濃煙|燒焦|電箱冒煙|掣房冒煙/i,
  /collaps|falling\s*concrete|ceiling\s*fell|冧樓|塌|石屎跌落|天花跌|大塊跌落/i,
  /trapped|lift\s*stuck|injured|bleeding|困𨋢|𨋢困人|電梯困人|升降機困人|困梯|受傷|暈低|救命/i,
  /electric\s*shock|sparking|exposed\s*live|觸電|電線火花|跳掣漏電|漏電/i,
];

export const DEFECT_RULES = [
  {
    code: 'MBIS-SPALL-01',
    severity: 'HIGH',
    slaHours: 24,
    statutoryRef: 'Buildings Ordinance (Cap. 123) §26 / MBIS External Wall & Concrete Integrity',
    keywords:
      /spall|rebar|rust|crack|concrete|石屎|剝落|鋼筋|裂縫|批盪|(?:外牆|牆身|天花|柱|樑)(?:爆裂|爆開)|MBIS_SPALLING/i,
    zhName: '混凝土剝落／鋼筋外露風險',
    enName: 'Concrete Spalling / Exposed Rebar Risk',
    unitCostHkd: 4800,
    nextActionZh: '已即時派發緊急測量師上門檢查單（24 小時內），並請切勿站近剝落牆身或露台底部。',
    nextActionEn: 'Dispatched an urgent 24-hour Registered Inspector check. Please keep clear of the spalling wall or soffit.',
  },
  {
    code: 'CAP344-LEAK-02',
    severity: 'MEDIUM',
    slaHours: 48,
    statutoryRef: 'Building Management Ordinance (Cap. 344) / Joint Office Water Seepage Protocol',
    keywords:
      /leak|seep|water|damp|ceiling\s*wet|mould|mold|pipe\s*burst|burst\s*pipe|滲水|漏水|滴水|發霉|天花濕|水漬|水迹|水喉爆裂|水管爆裂|爆水喉|爆水管|CAP344_PIPE_BURST/i,
    zhName: '天花／外牆滲水及水喉爆裂異常',
    enName: 'Water Seepage / Pipe Burst & Dampness Ingress',
    unitCostHkd: 2600,
    nextActionZh: '已為您立案並自動預約滲水濕度檢測（48 小時內），同時備妥通知業主立案法團及滲水辦的記錄編號。',
    nextActionEn: 'Logged a 48-hour moisture meter inspection and prepared a timestamped Joint Office / IO escalation record.',
  },
  {
    code: 'MWIS-WINDOW-06',
    severity: 'HIGH',
    slaHours: 12,
    statutoryRef: 'Buildings Ordinance (Cap. 123) §30C / MWIS Mandatory Window Inspection Scheme',
    keywords:
      /鋁窗|窗鉸|拉釘|鬆窗|窗框鬆|隻窗.*跌|window\s*hinge|loose\s*window|falling\s*window|rivet|MWIS_WINDOW/i,
    zhName: '高空鋁窗拉釘／窗鉸鬆脫危險（MWIS）',
    enName: 'Loose Aluminum Window Hinge / Rivet Falling Hazard (MWIS)',
    unitCostHkd: 3200,
    nextActionZh: '已即時派發第123章強制驗窗（MWIS）合資格人士 12 小時內緊急穩固跟進，請立即關緊該窗並避免靠近窗邊。',
    nextActionEn: 'Dispatched an urgent 12-hour Cap. 123 MWIS Qualified Person check. Please keep the window shut and stay clear during strong winds.',
  },
  {
    code: 'FIRE-EXIT-03',
    severity: 'HIGH',
    slaHours: 12,
    statutoryRef: 'Fire Safety (Buildings) Ordinance (Cap. 572) — Means of Escape Clearance',
    keywords: /stair|exit\s*block|fire\s*door|smoke\s*door|corridor|走火|防煙門|後樓梯|雜物阻塞|消防|CAP572_FIRE_EXIT/i,
    zhName: '防煙門／走火通道安全隱患',
    enName: 'Fire Door / Means-of-Escape Obstruction',
    unitCostHkd: 1200,
    nextActionZh: '已即時通知大廈管理處於 12 小時內清理走火通道並檢查防煙門氣鼓，保障全幢長者住戶安全。',
    nextActionEn: 'Alerted building management for mandatory 12-hour corridor clearance and fire-door closer check.',
  },
  {
    code: 'LIFT-COMMON-04',
    severity: 'MEDIUM',
    slaHours: 24,
    statutoryRef: 'Lifts and Escalators Ordinance (Cap. 618) / Common Parts Upkeep',
    keywords: /lift|elevator|light\s*out|handrail|電梯|𨋢|壞燈|扶手|走廊黑|CAP618_COMMON/i,
    zhName: '升降機／公用照明及長者扶手故障',
    enName: 'Lift / Staircase Lighting & Handrail Fault',
    unitCostHkd: 1800,
    nextActionZh: '已建立公用設施緊急維修工單（24 小時內跟進），防止長者於樓梯及走廊跌倒。',
    nextActionEn: 'Created a 24-hour common-area safety work order to prevent elderly slip-and-fall hazards.',
  },
];

export const DEFAULT_CARE_RULE = {
  code: 'GEN-CARE-05',
  severity: 'STANDARD',
  slaHours: 72,
  statutoryRef: 'Hong Kong Elderly Home Safety & Community Building Care Referral',
  zhName: '一般家居維修及長者安全諮詢',
  enName: 'General Home Safety & Maintenance Consultation',
  unitCostHkd: 900,
  nextActionZh: '我已經用廣東話幫您清楚記低晒，唔使寫表！社區支援義工同測量師會喺 72 小時內回電跟進。',
  nextActionEn: 'Recorded clearly — no web forms required. Our community surveyor team will call back within 72 hours.',
};

const DISTRICT_ALIASES = [
  { canonical: 'Sham Shui Po', pattern: /Sham\s*Shui\s*Po|深水埗|長沙灣|Cheung\s*Sha\s*Wan/i },
  { canonical: 'Mong Kok', pattern: /Mong\s*Kok|Yau\s*Ma\s*Tei|Tai\s*Kok\s*Tsui|旺角|油麻地|大角咀|油尖旺/i },
  { canonical: 'Wan Chai', pattern: /Wan\s*Chai|Causeway\s*Bay|灣仔|銅鑼灣/i },
  { canonical: 'Hung Hom', pattern: /Hung\s*Hom|To\s*Kwa\s*Wan|Kowloon\s*City|紅磡|土瓜灣|九龍城/i },
  { canonical: 'Kwun Tong', pattern: /Kwun\s*Tong|Ngau\s*Tau\s*Kok|觀塘|牛頭角|秀茂坪/i },
  { canonical: 'Tsuen Wan', pattern: /Tsuen\s*Wan|荃灣/i },
  { canonical: 'North Point', pattern: /North\s*Point|Chai\s*Wan|Shau\s*Kei\s*Wan|Eastern|北角|柴灣|筲箕灣|東區/i },
  { canonical: 'Central & Western', pattern: /Central|Sheung\s*Wan|Sai\s*Ying\s*Pun|Kennedy\s*Town|中環|上環|西營盤|堅尼地城|中西區/i },
  { canonical: 'Wong Tai Sin', pattern: /Wong\s*Tai\s*Sin|慈雲山|黃大仙/i },
  { canonical: 'Sha Tin', pattern: /Sha\s*Tin|沙田|大圍/i },
  { canonical: 'Kwai Tsing', pattern: /Kwai\s*Chung|Kwai\s*Tsing|Tsing\s*Yi|葵涌|葵青|青衣/i },
  { canonical: 'Tuen Mun', pattern: /Tuen\s*Mun|屯門/i },
  { canonical: 'Yuen Long', pattern: /Yuen\s*Long|元朗|天水圍/i },
  { canonical: 'Tai Po', pattern: /Tai\s*Po|大埔/i },
  { canonical: 'North District', pattern: /Sheung\s*Shui|Fanling|上水|粉嶺|北區/i },
  { canonical: 'Southern', pattern: /Aberdeen|Ap\s*Lei\s*Chau|香港仔|鴨脷洲|南區/i },
  { canonical: 'Sai Kung', pattern: /Sai\s*Kung|Tseung\s*Kwan\s*O|西貢|將軍澳/i },
  { canonical: 'Islands', pattern: /Tung\s*Chung|Lantau|東涌|離島/i },
  { canonical: 'Kowloon', pattern: /\bKowloon\b|九龍/i },
];

export function detectLanguage(text = '') {
  const s = String(text || '').trim();
  if (!s) return '';
  return /[\u4e00-\u9fff]/.test(s) ? 'zh-HK' : 'en-HK';
}

export function normalizeCanonicalDistrict(rawDistrict = '') {
  const s = String(rawDistrict || '');
  for (const entry of DISTRICT_ALIASES) {
    if (entry.pattern.test(s)) return entry.canonical;
  }
  return '';
}

export function extractBuildingAndUnit(text = '') {
  const nlp = analyzeCantoneseUtterance(text);
  const src = nlp.floorNormalizedText;

  // Match normalized floor + optional unit:
  // - Spoken/Arabic HK floors: "6樓B室", "12樓3號", "12樓3號室", "8樓 C室", "3樓至4樓"
  // - Code-switched / English HK floors: "6/F Flat B", "6/F B 室", "5/F", "12/F 3號"
  // - Standalone flat/room/level: "Flat 6B", "Unit 12A", "Room 304", "304室", "天台", "地舖", "閣樓", "地下大堂", "G/F", "R/F"
  const floorOrUnitRegex =
    /((?:[A-Z]\s*座\s*)?\d{1,3}\s*樓(?:\s*(?:至|-)\s*\d{1,3}\s*樓)?(?:\s*(?:[A-Z]\s*室|\d{1,4}\s*號(?:室|房|單位)?|[A-H]\b|室))?|\d{1,3}\s*\/F(?:\s*(?:至|-)\s*\d{1,3}\s*\/F)?(?:,?\s*(?:Flat|Unit|Room)\s+(?:\d{1,4}[A-Z]?|[A-H]\b)|\s*[A-Z]\s*室|\s+\d{1,4}\s*號(?:室|房)?)?|\b(?:Flat|Unit|Room)\s+(?:\d{1,4}[A-Z]?|[B-H]\b)|\b(?:Flat|Unit)\s+A\b|\d{2,4}\s*室|\b[A-Z]\s*室|平台|天台|地舖|地下舖|地下大堂|閣樓|\b(?:G|R|M)\/F\b)/i;

  let unitMatch = src.match(floorOrUnitRegex);
  // Guard against lowercase English "flat a ..." article false positive
  if (unitMatch && /^flat\s+a$/i.test(unitMatch[0]) && unitMatch[0] === unitMatch[0].toLowerCase()) {
    unitMatch = null;
  }

  let matchedDistrictText = '';
  let canonicalDistrict = '';
  for (const entry of DISTRICT_ALIASES) {
    const m = src.match(entry.pattern);
    if (m) {
      matchedDistrictText = m[0].trim();
      canonicalDistrict = entry.canonical;
      break;
    }
  }

  return {
    unit: unitMatch ? unitMatch[0].trim() : 'Pending confirmation',
    district: matchedDistrictText || 'Pending confirmation',
    canonicalDistrict: canonicalDistrict || '',
    hasUnit: Boolean(unitMatch),
    hasDistrict: Boolean(matchedDistrictText),
    isCodeSwitched: nlp.isCodeSwitched,
    floorNormalizedText: nlp.floorNormalizedText,
  };
}

export function isEmergencyUtterance(text = '') {
  const nlp = analyzeCantoneseUtterance(text);
  return EMERGENCY_PATTERNS.some((re) => re.test(nlp.normalizedText));
}

export function matchDefectRule(text = '') {
  const nlp = analyzeCantoneseUtterance(text);
  const allMatched = DEFECT_RULES.filter((r) => r.keywords.test(nlp.normalizedText));
  const primary = allMatched[0] || DEFAULT_CARE_RULE;
  return {
    rule: primary,
    isSpecificDefect: allMatched.length > 0,
    matchedCodes: allMatched.map((r) => r.code),
    nlp,
  };
}

export function computeTicketSha256({ id, createdAt, code, district = '', unit = '', transcript }) {
  return crypto
    .createHash('sha256')
    .update(`${id}|${createdAt}|${code}|${district}|${unit}|${transcript}`)
    .digest('hex');
}

export function evaluateVoiceUtterance(utterance, session = {}) {
  const text = String(utterance || '').trim();
  const nlp = analyzeCantoneseUtterance(text);
  const lang = detectLanguage(text) || session.lang || 'zh-HK';
  const location = extractBuildingAndUnit(text);
  const timestamp = new Date().toISOString();

  // 1. HARD ZERO-HALLUCINATION LIFE-SAFETY ESCALATION GATE
  if (isEmergencyUtterance(text)) {
    const ticketId = `SOS-999-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const district = location.hasDistrict ? location.district : (session.knownDistrict || 'Hong Kong Aging Tenement');
    const unit = location.hasUnit ? location.unit : (session.knownUnit || 'Pending confirmation');
    const underlyingMatch = matchDefectRule(text);
    const sha256 = computeTicketSha256({
      id: ticketId,
      createdAt: timestamp,
      code: 'LIFE-SAFETY-999',
      district,
      unit,
      transcript: text,
    });
    const ticket = {
      id: ticketId,
      createdAt: timestamp,
      lang,
      codeSwitched: nlp.isCodeSwitched,
      matchedCodes: ['LIFE-SAFETY-999', ...underlyingMatch.matchedCodes],
      severity: 'CRITICAL_999',
      code: 'LIFE-SAFETY-999',
      category: lang === 'zh-HK' ? '即時生命安全危機（氣體／火警／塌落／受困）' : 'CRITICAL LIFE-SAFETY EMERGENCY',
      statutoryRef: underlyingMatch.isSpecificDefect
        ? `Immediate Hong Kong 999 Emergency Services Escalation (Zero AI Delay) · Linked ${underlyingMatch.rule.statutoryRef}`
        : 'Immediate Hong Kong 999 Emergency Services Escalation (Zero AI Delay)',
      district,
      canonicalDistrict: location.canonicalDistrict || '',
      unit,
      transcript: text,
      slaHours: 0,
      estRepairHkd: 0,
      sha256,
      escalatedTo999: true,
    };
    const reply =
      lang === 'zh-HK'
        ? `婆婆／伯伯請冷靜！系統偵測到即時危險（可能涉及煤氣、火警、漏電或受困）。請立即離開現場到安全地方，我正為您接駁 999 緊急熱線並同步發送警報俾大廈管理處，記錄編號係 ${ticketId}。`
        : `Please stay calm and move to a safe area immediately. We detected a life-safety hazard. I am escalating straight to Hong Kong 999 emergency dispatch and alerting your building manager now. Reference ${ticketId}.`;
    return { reply, ticket, action: 'escalate_999', lang, location, nlp };
  }

  // 2. STRUCTURED BUILDING-SAFETY DEFECT CLASSIFICATION
  const { rule: matched, matchedCodes } = matchDefectRule(text);

  const ticketId = `CV-${matched.code.split('-')[1]}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const district = location.hasDistrict ? location.district : 'Hong Kong Aging Tenement';
  const unit = location.unit;
  const sha256 = computeTicketSha256({
    id: ticketId,
    createdAt: timestamp,
    code: matched.code,
    district,
    unit,
    transcript: text,
  });

  const ticket = {
    id: ticketId,
    createdAt: timestamp,
    lang,
    codeSwitched: nlp.isCodeSwitched,
    matchedCodes: matchedCodes.length > 0 ? matchedCodes : [matched.code],
    severity: matched.severity,
    code: matched.code,
    category: lang === 'zh-HK' ? matched.zhName : matched.enName,
    statutoryRef: matched.statutoryRef,
    district,
    canonicalDistrict: location.canonicalDistrict || '',
    unit,
    transcript: text,
    slaHours: matched.slaHours,
    estRepairHkd: matched.unitCostHkd,
    sha256,
    escalatedTo999: false,
  };

  const reply =
    lang === 'zh-HK'
      ? `收到晒！我已經幫您將「${matched.zhName}」立咗案，編號係 ${ticketId}（已生成防篡改時間戳）。${matched.nextActionZh} 請問仲有冇其他單位位置或細節想我順手記低？`
      : `Got it! I logged your ${matched.enName} under ticket ${ticketId} with a tamper-evident timestamp. ${matched.nextActionEn} Would you like to add your exact floor or unit number?`;

  return { reply, ticket, action: 'ticket_created', lang, location, nlp };
}

/**
 * Generates exact Twilio ConversationRelay TwiML XML response.
 * Supports Cantonese (yue-Hant-HK) and English (en-US) low-latency turn-taking.
 */
export function buildConversationRelayTwiml({ wsUrl, lang = 'yue-Hant-HK' }) {
  const welcome =
    lang.startsWith('yue') || lang.startsWith('zh')
      ? '你好，歡迎致電安居聲線 CivicVoice HK 免費長者樓宇安全熱線。唔使填表，直接講廣東話或中英夾雜話我知屋企有冇滲水、石屎剝落或者安全問題就得。'
      : 'Hello, welcome to CivicVoice HK elderly building safety hotline. No web forms needed — just tell me in English or Cantonese about any concrete spalling, water leak, or urgent hazard.';
  const esc = (s) =>
    String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect>
    <ConversationRelay url="${esc(wsUrl)}" welcomeGreeting="${esc(welcome)}" transcriptionLanguage="${esc(lang)}" ttsLanguage="${esc(lang)}" dtmfDetection="true" interruptible="true" />
  </Connect>
</Response>`;
}

/**
 * Deterministic Hong Kong Building-Safety & Emergency Triage Engine
 * Zero-hallucination safety escalation (Cap. 123 MBIS + 999 Life-Safety Gate)
 * Supports Cantonese (yue-Hant-HK) & English real-time phone calls via Twilio ConversationRelay.
 */
import crypto from 'node:crypto';

export const EMERGENCY_PATTERNS = [
  /gas\s*leak|smell\s*gas|煤氣|石油氣|漏氣/i,
  /fire|smoke|burning|火燭|著火|濃煙|燒焦/i,
  /collaps|falling\s*concrete|ceiling\s*fell|冧樓|塌|石屎跌落|天花跌|大塊跌落/i,
  /trapped|lift\s*stuck|injured|bleeding|困𨋢|困梯|受傷|暈低|救命/i,
  /electric\s*shock|sparking|exposed\s*live|觸電|電線火花|漏電/i,
];

export const DEFECT_RULES = [
  {
    code: 'MBIS-SPALL-01',
    severity: 'HIGH',
    slaHours: 24,
    statutoryRef: 'Buildings Ordinance (Cap. 123) §26 / MBIS External Wall & Concrete Integrity',
    keywords: /spall|rebar|rust|crack|concrete|石屎|剝落|鋼筋|裂縫|爆裂|批盪/i,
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
    keywords: /leak|seep|water|damp|ceiling\s*wet|mould|滲水|漏水|滴水|發霉|天花濕|水漬/i,
    zhName: '天花／外牆滲水及潮濕異常',
    enName: 'Water Seepage & Dampness Ingress',
    unitCostHkd: 2600,
    nextActionZh: '已為您立案並自動預約滲水濕度檢測（48 小時內），同時備妥通知業主立案法團及滲水辦的記錄編號。',
    nextActionEn: 'Logged a 48-hour moisture meter inspection and prepared a timestamped Joint Office / IO escalation record.',
  },
  {
    code: 'FIRE-EXIT-03',
    severity: 'HIGH',
    slaHours: 12,
    statutoryRef: 'Fire Safety (Buildings) Ordinance (Cap. 572) — Means of Escape Clearance',
    keywords: /stair|exit\s*block|fire\s*door|corridor|走火|防煙門|後樓梯|雜物阻塞|消防/i,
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
    keywords: /lift|elevator|light\s*out|handrail|電梯|𨋢|壞燈|扶手|走廊黑/i,
    zhName: '升降機／公用照明及長者扶手故障',
    enName: 'Lift / Staircase Lighting & Handrail Fault',
    unitCostHkd: 1800,
    nextActionZh: '已建立公用設施緊急維修工單（24 小時內跟進），防止長者於樓梯及走廊跌倒。',
    nextActionEn: 'Created a 24-hour common-area safety work order to prevent elderly slip-and-fall hazards.',
  },
];

export function detectLanguage(text = '') {
  return /[\u4e00-\u9fff]/.test(text) ? 'zh-HK' : 'en-HK';
}

export function extractBuildingAndUnit(text = '') {
  const unitMatch = text.match(/(\d{1,2}\s*[\/F樓]\s*[A-H室]?|\bFlat\s+[A-H0-9]+\b|\bRoom\s+\d+\b|\b[A-H]室\b)/i);
  const districtMatch = text.match(/(Kowloon|Mong\s*Kok|Sham\s*Shui\s*Po|Wan\s*Chai|Hung\s*Hom|Kwun\s*Tong|Tsuen\s*Wan|九龍|旺角|深水埗|灣仔|紅磡|觀塘|土瓜灣|荃灣)/i);
  return {
    unit: unitMatch ? unitMatch[0].trim() : 'Pending confirmation',
    district: districtMatch ? districtMatch[0].trim() : 'Hong Kong Aging Tenement',
  };
}

export function evaluateVoiceUtterance(utterance, session = {}) {
  const text = String(utterance || '').trim();
  const lang = detectLanguage(text) || session.lang || 'zh-HK';
  const location = extractBuildingAndUnit(text);
  const timestamp = new Date().toISOString();

  // 1. HARD ZERO-HALLUCINATION LIFE-SAFETY ESCALATION GATE
  const isEmergency = EMERGENCY_PATTERNS.some((re) => re.test(text));
  if (isEmergency) {
    const ticketId = `SOS-999-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const sha256 = crypto
      .createHash('sha256')
      .update(`${ticketId}|${timestamp}|${text}`)
      .digest('hex');
    const ticket = {
      id: ticketId,
      createdAt: timestamp,
      lang,
      severity: 'CRITICAL_999',
      code: 'LIFE-SAFETY-999',
      category: lang === 'zh-HK' ? '即時生命安全危機（氣體／火警／塌落／受困）' : 'CRITICAL LIFE-SAFETY EMERGENCY',
      statutoryRef: 'Immediate Hong Kong 999 Emergency Services Escalation (Zero AI Delay)',
      district: location.district,
      unit: location.unit,
      transcript: text,
      slaHours: 0,
      estRepairHkd: 0,
      sha256,
      escalatedTo999: true,
    };
    const reply =
      lang === 'zh-HK'
        ? `婆婆／伯伯請冷靜！系統偵測到即時危險（可能涉及煤氣、火警或石屎塌落）。請立即離開現場到安全地方，我正為您接駁 999 緊急熱線並同步發送警報俾大廈管理處，記錄編號係 ${ticketId}。`
        : `Please stay calm and move to a safe area immediately. We detected a life-safety hazard. I am escalating straight to Hong Kong 999 emergency dispatch and alerting your building manager now. Reference ${ticketId}.`;
    return { reply, ticket, action: 'escalate_999', lang };
  }

  // 2. STRUCTURED BUILDING-SAFETY DEFECT CLASSIFICATION
  const matched =
    DEFECT_RULES.find((r) => r.keywords.test(text)) || {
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

  const ticketId = `CV-${matched.code.split('-')[1]}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const sha256 = crypto
    .createHash('sha256')
    .update(`${ticketId}|${timestamp}|${matched.code}|${text}`)
    .digest('hex');

  const ticket = {
    id: ticketId,
    createdAt: timestamp,
    lang,
    severity: matched.severity,
    code: matched.code,
    category: lang === 'zh-HK' ? matched.zhName : matched.enName,
    statutoryRef: matched.statutoryRef,
    district: location.district,
    unit: location.unit,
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

  return { reply, ticket, action: 'ticket_created', lang };
}

/**
 * Generates exact Twilio ConversationRelay TwiML XML response.
 * Supports Cantonese (yue-Hant-HK) and English (en-US) low-latency turn-taking.
 */
export function buildConversationRelayTwiml({ wsUrl, lang = 'yue-Hant-HK' }) {
  const welcome =
    lang.startsWith('yue') || lang.startsWith('zh')
      ? '你好，歡迎致電安居聲線 CivicVoice HK 免費長者樓宇安全熱線。唔使填表，直接講廣東話話我知屋企有冇滲水、石屎剝落或者安全問題就得。'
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

/**
 * Enterprise Estate-Risk Watchdog & RFC-4180 Formula-Injection-Safe CSV Compliance Exporter (v3.0)
 *
 *  1. Aggregates live district/building defect clusters & severity weights into 0–100 risk scores.
 *  2. Flags repeat-defect or life-safety hotspots for mandatory Buildings Department Cap. 123 MBIS inspection.
 *  3. Calculates annualized property-management call-center + litigation/escalation cost avoidance
 *     across a 50-estate aging residential portfolio.
 *  4. Exports an RFC-4180 compliant, OWASP formula-injection-safe CSV audit ledger neutralizing
 *     `=`, `+`, `-`, `@`, `\t`, and `\r` prefixed payloads.
 */
import { normalizeCanonicalDistrict } from './triage.mjs';

const FORMULA_DANGEROUS_PREFIX_RE = /^[\s]*[=+\-@]|^[\t\r]/;

/**
 * Neutralizes CSV / Spreadsheet DDE & Formula Injection (`=`, `+`, `-`, `@`, `\t`, `\r`)
 * and applies strict RFC-4180 double-quote escaping.
 */
export function sanitizeCsvCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Negative numbers could theoretically start with '-', neutralize if < 0 just in case
    return value < 0 ? `'${String(value)}` : String(value);
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';

  let str = String(value);
  if (FORMULA_DANGEROUS_PREFIX_RE.test(str)) {
    str = `'${str}`;
  }

  // RFC-4180: quote cells containing comma, double-quote, CR, LF, or leading/trailing spaces
  if (/[",\r\n]/.test(str) || str !== str.trim()) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Computes live Hong Kong district/estate risk scores, Cap. 123 MBIS mandatory inspection flags,
 * and 50-estate portfolio annualized cost-avoidance projections.
 */
export function computeEstateRiskAnalytics({ tickets = [], portfolioEstates = 50 } = {}) {
  const districtMap = new Map();
  const defectBreakdown = {
    'LIFE-SAFETY-999': 0,
    'MBIS-SPALL-01': 0,
    'CAP344-LEAK-02': 0,
    'FIRE-EXIT-03': 0,
    'LIFT-COMMON-04': 0,
    'GEN-CARE-05': 0,
  };

  let observedCallCenterSum = 0;
  let observedLiabilitySum = 0;
  let observedHandleSecSum = 0;
  let roiTicketCount = 0;

  for (const t of tickets) {
    const code = t.code || 'GEN-CARE-05';
    defectBreakdown[code] = (defectBreakdown[code] || 0) + 1;

    const canonical =
      normalizeCanonicalDistrict(t.district || '') ||
      (t.district && t.district !== 'Pending confirmation' ? t.district : 'HK Metro Unassigned');

    if (!districtMap.has(canonical)) {
      districtMap.set(canonical, {
        district: canonical,
        rawDistrictSample: t.district || canonical,
        ticketCount: 0,
        critical999Count: 0,
        highSeverityCount: 0,
        spallingCount: 0,
        seepageCount: 0,
        fireHazardCount: 0,
        liftCommonCount: 0,
        rawScore: 0,
        ticketIds: [],
      });
    }

    const bucket = districtMap.get(canonical);
    bucket.ticketCount += 1;
    bucket.ticketIds.push(t.id);

    if (t.escalatedTo999 || code === 'LIFE-SAFETY-999') {
      bucket.critical999Count += 1;
      bucket.rawScore += 48;
    } else if (code === 'MBIS-SPALL-01') {
      bucket.highSeverityCount += 1;
      bucket.spallingCount += 1;
      bucket.rawScore += 36;
    } else if (code === 'FIRE-EXIT-03') {
      bucket.highSeverityCount += 1;
      bucket.fireHazardCount += 1;
      bucket.rawScore += 30;
    } else if (code === 'CAP344-LEAK-02') {
      bucket.seepageCount += 1;
      bucket.rawScore += 20;
    } else if (code === 'LIFT-COMMON-04') {
      bucket.liftCommonCount += 1;
      bucket.rawScore += 18;
    } else {
      bucket.rawScore += 10;
    }

    if (t.dispatch?.roi) {
      observedCallCenterSum += t.dispatch.roi.callCenterSavingsHkd || 0;
      observedLiabilitySum += t.dispatch.roi.avoidedEscalationHkd || 0;
      observedHandleSecSum += t.dispatch.roi.handleTimeSavedSec || 0;
      roiTicketCount += 1;
    }
  }

  const districtProfiles = [];
  for (const b of districtMap.values()) {
    // Repeat-defect clustering amplifier (+14 pts per additional defect in the same district)
    const repeatClusterBonus = b.ticketCount > 1 ? (b.ticketCount - 1) * 14 : 0;
    const riskScore = Math.min(100, b.rawScore + repeatClusterBonus);

    const mandatoryMbisFlag = Boolean(
      b.critical999Count > 0 || b.spallingCount >= 1 || b.highSeverityCount >= 2 || b.ticketCount >= 2
    );

    let riskTier = 'LOW';
    if (b.critical999Count > 0 || riskScore >= 70) {
      riskTier = 'CRITICAL_WATCH';
    } else if (mandatoryMbisFlag || riskScore >= 35) {
      riskTier = 'MANDATORY_MBIS';
    } else if (riskScore >= 18) {
      riskTier = 'ELEVATED';
    }

    let recommendedAction = 'Routine Cap. 344 Incorporated Owners Preventive Maintenance';
    if (b.critical999Count > 0) {
      recommendedAction =
        'Immediate FSD/Towngas/EMSD Clearance + Cap. 123 §26 Emergency Dangerous-Structure Survey';
    } else if (b.spallingCount >= 1) {
      recommendedAction =
        'Appoint Registered Inspector (RI) under Cap. 123 Mandatory Building Inspection Scheme (MBIS)';
    } else if (b.ticketCount >= 2) {
      recommendedAction =
        'Repeat-Defect Hotspot: Schedule Whole-Block Cap. 123 MBIS + JOSO Infrared Seepage Audit';
    } else if (b.fireHazardCount >= 1) {
      recommendedAction = 'Cap. 572 Fire Safety Direction: 12-Hour Means-of-Escape & Smoke-Door Rectification';
    }

    districtProfiles.push({
      district: b.district,
      ticketCount: b.ticketCount,
      critical999Count: b.critical999Count,
      highSeverityCount: b.highSeverityCount,
      spallingCount: b.spallingCount,
      seepageCount: b.seepageCount,
      fireHazardCount: b.fireHazardCount,
      riskScore,
      riskTier,
      mandatoryMbisFlag,
      recommendedAction,
      ticketIds: b.ticketIds,
    });
  }

  districtProfiles.sort((a, b) => b.riskScore - a.riskScore || b.ticketCount - a.ticketCount);
  const mbisHotspots = districtProfiles.filter((d) => d.mandatoryMbisFlag);

  const overallPortfolioRiskScore =
    districtProfiles.length > 0
      ? Math.min(
          100,
          Math.round(
            districtProfiles.reduce((acc, d) => acc + d.riskScore, 0) / districtProfiles.length +
              Math.min(20, mbisHotspots.length * 5)
          )
        )
      : 0;

  // Annualized 50-Estate Portfolio Projection (benchmark: 18 elderly safety/repair calls per estate/month)
  const parsedEstates = Number(portfolioEstates);
  const estatesCount =
    Number.isFinite(parsedEstates) && parsedEstates >= 1 ? Math.min(10000, Math.round(parsedEstates)) : 50;
  const callsPerEstatePerMonth = 18;
  const annualPortfolioCallsProjected = estatesCount * callsPerEstatePerMonth * 12; // 10,800 calls/yr for 50 estates

  const avgCallCenterSavingsHkd = roiTicketCount > 0 ? observedCallCenterSum / roiTicketCount : 172;
  const avgLiabilityAvoidedHkd = roiTicketCount > 0 ? observedLiabilitySum / roiTicketCount : 4800;
  const avgHandleSecSaved = roiTicketCount > 0 ? observedHandleSecSum / roiTicketCount : 780;

  const annualCallCenterSavingsHkd = Math.round(annualPortfolioCallsProjected * avgCallCenterSavingsHkd);
  // Conservative 22% statutory escalation-prevention incidence across annual intake volume
  const annualLitigationAndEscalationAvoidedHkd = Math.round(
    annualPortfolioCallsProjected * 0.22 * avgLiabilityAvoidedHkd
  );
  const annualTotalCostAvoidanceHkd =
    annualCallCenterSavingsHkd + annualLitigationAndEscalationAvoidedHkd;
  const annualAgentHoursSaved = Math.round((annualPortfolioCallsProjected * avgHandleSecSaved) / 3600);

  return {
    generatedAt: new Date().toISOString(),
    totalTicketsAnalyzed: tickets.length,
    overallPortfolioRiskScore,
    mbisHotspotCount: mbisHotspots.length,
    mbisHotspots,
    districtProfiles,
    defectBreakdown,
    portfolioProjection: {
      portfolioEstates: estatesCount,
      annualPortfolioCallsProjected,
      annualCallCenterSavingsHkd,
      annualLitigationAndEscalationAvoidedHkd,
      annualTotalCostAvoidanceHkd,
      annualAgentHoursSaved,
      methodology:
        '50-estate HK aging tenement benchmark (18 elderly hotline calls/estate/mo; 100% automated bilingual voice triage + 22% early-SLA statutory/litigation escalation avoidance)',
    },
  };
}

export const CSV_AUDIT_HEADERS = Object.freeze([
  'block_index',
  'timestamp_utc',
  'event_type',
  'ticket_id',
  'call_sid',
  'severity',
  'defect_code',
  'statutory_ref',
  'district',
  'unit',
  'contractor_license',
  'eta_minutes',
  'est_repair_hkd',
  'net_savings_hkd',
  'sms_receipt_id',
  'transcript',
  'voice_sha256',
  'prev_hash',
  'entry_hash',
  'chain_verified',
]);

/**
 * Exports the full SHA-256 hash-chained audit ledger enriched with ticket, contractor,
 * SMS receipt, and verbatim transcript metadata in RFC-4180 formula-injection-safe CSV format.
 */
export function exportAuditLedgerCsv({
  ledgerEntries = [],
  tickets = [],
  ledgerIntegrity = { valid: true },
} = {}) {
  const ticketById = new Map();
  for (const t of tickets) {
    if (t?.id) ticketById.set(t.id, t);
  }

  const lines = [CSV_AUDIT_HEADERS.join(',')];

  for (const entry of ledgerEntries) {
    const t = ticketById.get(entry.ticketId) || {};
    const s = entry.summary || {};
    const d = t.dispatch || {};
    const transcriptOrNote =
      t.transcript || s.utteranceUntilInterrupt || `[${entry.eventType}]`;

    const row = [
      entry.index,
      entry.timestamp,
      entry.eventType,
      entry.ticketId,
      entry.callSid,
      s.severity || t.severity || 'INFO',
      s.code || t.code || 'N/A',
      t.statutoryRef || 'N/A',
      s.district || t.district || 'N/A',
      s.unit || t.unit || 'N/A',
      d.regLicense || 'N/A',
      s.etaMinutes ?? d.etaMinutes ?? '',
      s.estRepairHkd ?? t.estRepairHkd ?? '',
      s.savingsHkd ?? d.roi?.totalNetSavingsHkd ?? '',
      t.smsReceipt?.receiptId || 'N/A',
      transcriptOrNote,
      s.voiceSha256 || t.sha256 || '',
      entry.prevHash,
      entry.entryHash,
      Boolean(ledgerIntegrity?.valid),
    ];

    lines.push(row.map((cell) => sanitizeCsvCell(cell)).join(','));
  }

  return `${lines.join('\r\n')}\r\n`;
}

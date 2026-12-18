import type {
  ResearchBrief,
  ResearchLead,
  ResearchSourceType,
} from "./types.js";

export type LeadAssessmentStatus = "ready" | "needs_check" | "rejected";

export interface LeadAssessment {
  name: string;
  status: LeadAssessmentStatus;
  distinctDomains: string[];
  sourceDomains: Array<string | null>;
  hasIndependentSource: boolean;
  hasFreshSource: boolean;
  hasValidNegativeCheck: boolean;
  hasCounterEvidence: boolean;
  reasons: string[];
}

export interface ResearchBriefAssessment {
  question: string;
  generatedAt: string;
  freshnessMonths: number;
  leads: LeadAssessment[];
  counts: {
    ready: number;
    needs_check: number;
    rejected: number;
  };
}

const NON_INDEPENDENT_SOURCE_TYPES = new Set<ResearchSourceType>([
  "official",
  "ecommerce",
  "listicle",
]);

const TWO_LEVEL_PUBLIC_SUFFIXES = new Set<string>([
  "com.cn",
  "net.cn",
  "org.cn",
  "gov.cn",
  "edu.cn",
  "ac.cn",
  "co.uk",
  "org.uk",
  "ac.uk",
  "gov.uk",
  "co.jp",
  "ne.jp",
  "or.jp",
  "go.jp",
  "com.hk",
  "org.hk",
  "edu.hk",
  "gov.hk",
  "com.tw",
  "org.tw",
  "edu.tw",
  "gov.tw",
  "com.au",
  "net.au",
  "org.au",
  "com.sg",
  "co.kr",
  "or.kr",
  "com.br",
  "com.my",
  "co.nz",
  "co.in",
  "com.mx",
  "co.za",
]);

function isPrivateOrLoopbackHost(host: string): boolean {
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.includes(":")
  ) {
    return true;
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Extracts a normalized registrable domain (eTLD+1) strictly from a URL's hostname.
 * Returns null for invalid, non-http(s), loopback/private, single-label, or bare public-suffix URLs.
 */
export function extractRegistrableDomain(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
    if (!host || !host.includes(".") || isPrivateOrLoopbackHost(host)) return null;

    // Public IPv4 returned as-is
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      return host;
    }

    const parts = host.split(".").filter(Boolean);
    if (parts.length < 2) return null;
    if (parts.length === 2) {
      const joined = parts.join(".");
      return TWO_LEVEL_PUBLIC_SUFFIXES.has(joined) ? null : joined;
    }

    const lastTwo = parts.slice(-2).join(".");
    if (TWO_LEVEL_PUBLIC_SUFFIXES.has(lastTwo) && parts.length >= 3) {
      return parts.slice(-3).join(".");
    }
    return lastTwo;
  } catch {
    return null;
  }
}

function isWithinFreshnessWindow(
  publishedAt: string | undefined,
  nowDate: Date,
  freshnessMonths: number,
): boolean {
  if (!publishedAt) return false;
  const match = publishedAt.trim().match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/);
  if (!match) return false;
  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  if (month < 1 || month > 12) return false;

  const dayStr = match[3];
  if (dayStr !== undefined) {
    const day = Number.parseInt(dayStr, 10);
    if (day < 1 || day > 31) return false;
    const check = new Date(Date.UTC(year, month - 1, day));
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    ) {
      return false;
    }
    // Allow at most +1 day for UTC vs +08:00 timezone skew
    if (check.getTime() > nowDate.getTime() + 86_400_000) {
      return false;
    }
  } else {
    // YYYY-MM: allow next month ONLY when UTC+1 day crosses into that month (timezone skew)
    const maxNow = new Date(nowDate.getTime() + 86_400_000);
    const maxNowIdx = maxNow.getUTCFullYear() * 12 + maxNow.getUTCMonth();
    const pubIdxCheck = year * 12 + (month - 1);
    if (pubIdxCheck > maxNowIdx) return false;
  }

  const nowIdx = nowDate.getUTCFullYear() * 12 + nowDate.getUTCMonth();
  const pubIdx = year * 12 + (month - 1);
  const ageMonths = nowIdx - pubIdx;
  return ageMonths <= freshnessMonths;
}

/**
 * Deterministic cross-verification of a Step 0 open-web research lead.
 * - Hostnames are always derived from `new URL(source.url).hostname`; any self-reported `domain` is ignored.
 * - `rejected`: severe negativeCheck OR all sources are official/ecommerce/listicle (GEO/软文 signature).
 * - `ready`: >=2 distinct domains, >=1 independent source, >=1 fresh source within window,
 *   valid non-severe negativeCheck (with sourceUrls or noFindingsConfirmed), and >=1 con/neutral source or negativeCheck URL.
 * - `needs_check`: everything else.
 */
export function assessLead(
  lead: ResearchLead,
  nowIso?: string,
  freshnessMonths = 18,
): LeadAssessment {
  const parsedNow = nowIso ? new Date(nowIso) : new Date();
  const nowDate = Number.isNaN(parsedNow.getTime()) ? new Date() : parsedNow;

  const sourceDomains = lead.sources.map((s) => extractRegistrableDomain(s.url));
  const distinctDomains = [...new Set(sourceDomains.filter((d): d is string => d !== null))];
  const validSources = lead.sources.filter((_, idx) => sourceDomains[idx] !== null);

  const hasIndependentSource = validSources.some(
    (s) => !NON_INDEPENDENT_SOURCE_TYPES.has(s.type),
  );
  const allNonIndependent =
    validSources.length > 0 &&
    validSources.every((s) => NON_INDEPENDENT_SOURCE_TYPES.has(s.type));

  const hasFreshSource = validSources.some((s) =>
    isWithinFreshnessWindow(s.publishedAt, nowDate, freshnessMonths),
  );

  const validNegativeUrls = (lead.negativeCheck?.sourceUrls ?? []).filter(
    (u) => extractRegistrableDomain(u) !== null,
  );
  const isSevereNegative = lead.negativeCheck?.verdict === "severe";
  const hasValidNegativeCheck = Boolean(
    lead.negativeCheck &&
      !isSevereNegative &&
      (validNegativeUrls.length >= 1 ||
        (lead.negativeCheck.verdict === "clean" &&
          lead.negativeCheck.noFindingsConfirmed === true)),
  );

  const hasConOrNeutralSource = validSources.some(
    (s) => s.stance === "con" || s.stance === "neutral",
  );
  const hasCounterEvidence = hasConOrNeutralSource || validNegativeUrls.length >= 1;

  const reasons: string[] = [];

  if (isSevereNegative) {
    reasons.push("反向排雷检出严重翻车/质量问题（verdict=severe）");
  }
  if (allNonIndependent) {
    reasons.push("全部信源均为官方/电商/榜单软文（official/ecommerce/listicle），疑似 GEO 软文污染");
  }
  if (isSevereNegative || allNonIndependent) {
    return {
      name: lead.name,
      status: "rejected",
      distinctDomains,
      sourceDomains,
      hasIndependentSource,
      hasFreshSource,
      hasValidNegativeCheck,
      hasCounterEvidence,
      reasons,
    };
  }

  if (lead.sources.length === 0) {
    reasons.push("缺少外部信源 URL");
  }
  if (distinctDomains.length < 2) {
    reasons.push(`独立信源域名不足 2 个（当前 ${distinctDomains.length} 个）`);
  }
  if (!hasIndependentSource) {
    reasons.push("缺少非软文独立信源（需拆解/实测/真实用户论坛/评测媒体）");
  }
  if (!hasFreshSource) {
    reasons.push(`缺少近 ${freshnessMonths} 个月内的时效信源`);
  }
  if (!hasValidNegativeCheck) {
    reasons.push("缺少有效的反向排雷核验（需附排雷来源 URL 或明确勾选 noFindingsConfirmed）");
  }
  if (!hasCounterEvidence) {
    reasons.push("缺少中立/负面声音或反向排雷实证链接（清一色好评需警惕水军）");
  }

  const status: LeadAssessmentStatus = reasons.length === 0 ? "ready" : "needs_check";

  return {
    name: lead.name,
    status,
    distinctDomains,
    sourceDomains,
    hasIndependentSource,
    hasFreshSource,
    hasValidNegativeCheck,
    hasCounterEvidence,
    reasons,
  };
}

/** Runs `assessLead` over every lead in a `ResearchBrief` and summarizes counts. */
export function assessResearchBrief(
  brief: ResearchBrief,
  nowIso?: string,
  freshnessMonths = 18,
): ResearchBriefAssessment {
  const leads = brief.leads.map((lead) => assessLead(lead, nowIso, freshnessMonths));
  const counts = {
    ready: leads.filter((l) => l.status === "ready").length,
    needs_check: leads.filter((l) => l.status === "needs_check").length,
    rejected: leads.filter((l) => l.status === "rejected").length,
  };
  return {
    question: brief.question,
    generatedAt: brief.generatedAt,
    freshnessMonths,
    leads,
    counts,
  };
}

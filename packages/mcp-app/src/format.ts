export const CURATO_LOGO_SVG = `<svg class="brand-logo" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none" aria-hidden="true"><defs><linearGradient id="cbg" x1="0" y1="0" x2="0" y2="128" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#E35D3C"/><stop offset="100%" stop-color="#C43526"/></linearGradient><linearGradient id="cgd" x1="66" y1="74" x2="90" y2="96" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#FCE08B"/><stop offset="100%" stop-color="#E4A93C"/></linearGradient></defs><rect width="128" height="128" rx="28" fill="url(#cbg)"/><path d="M51 44V35C51 28.9 56.8 24 64 24C71.2 24 77 28.9 77 35V44" stroke="#FFF8EE" stroke-width="7.5" stroke-linecap="round"/><path fill-rule="evenodd" clip-rule="evenodd" d="M44 43H84C86.8 43 89.2 45 89.7 47.8L95.5 89.5C95.8 92.2 94.8 94.9 92.8 96.7L88.5 100.5C87.3 101.5 85.8 102 84.2 102H66.5V93.5C78.9 92.3 88.5 82.6 89.6 70.2H93.2V66.5H85.8C84.5 55.6 75.2 47.2 64 47.2C51.8 47.2 42 57 42 69.2C42 80.5 50.5 89.8 61.5 91V102H43.8C42.2 102 40.7 101.5 39.5 100.5L35.2 96.7C33.2 94.9 32.2 92.2 32.5 89.5L38.3 47.8C38.8 45 41.2 43 44 43Z" fill="#FFF8EE"/><circle cx="64" cy="69.2" r="15.5" stroke="#FFF8EE" stroke-width="5.2"/><path d="M66.5 89.5C77 88.4 85.4 80 86.5 69.5" stroke="url(#cgd)" stroke-width="4.4" stroke-linecap="round"/><path d="M77.5 81.5L73.5 77.5" stroke="url(#cgd)" stroke-width="4.4" stroke-linecap="round"/></svg>`;

export function esc(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function fmtCents(cents: number | undefined): string {
  if (typeof cents !== "number" || !Number.isFinite(cents)) return "—";
  const neg = cents < 0;
  const abs = Math.abs(cents);
  return `${neg ? "-" : ""}¥${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

export function fmtValue(val: unknown): string {
  if (val === undefined || val === null) return "（空）";
  if (typeof val === "boolean") return val ? "是" : "否";
  if (Array.isArray(val)) return val.length === 0 ? "[]" : val.join("、");
  if (typeof val === "object") return JSON.stringify(val);
  return String(val);
}

export function isSafeHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function extractHostLite(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, "");
  } catch {
    return rawUrl;
  }
}

export function relationLabel(rel?: string): string {
  if (rel === "self") return "本人";
  if (rel === "family") return "家人";
  if (rel === "friend") return "朋友";
  return "成员";
}

export function missionStatusLabel(status?: string): string {
  if (status === "active") return "进行中";
  if (status === "completed") return "已完成";
  if (status === "archived") return "已归档";
  return String(status || "");
}

export function missionStatusPillClass(status?: string): string {
  if (status === "active") return "pill-pass";
  if (status === "completed") return "pill-info";
  return "pill-neutral";
}

export function trustTierPillClass(tier?: unknown): string {
  const norm = String(tier || "T4").toUpperCase();
  if (norm === "T1") return "pill-t1";
  if (norm === "T2") return "pill-t2";
  if (norm === "T3") return "pill-t3";
  return "pill-t4";
}

export function verdictPillClass(verdict?: unknown): string {
  const norm = String(verdict || "WARN").toUpperCase();
  if (norm === "PASS") return "pill-pass";
  if (norm === "BLOCK") return "pill-block";
  return "pill-warn";
}

export function ruleSourceLabel(src?: string): string {
  if (src === "L1") return "L1长期规则";
  if (src === "L2") return "L2任务规则";
  if (src === "merged") return "L1+L2合并";
  if (src === "none") return "无品类规则";
  return src ? String(src) : "";
}

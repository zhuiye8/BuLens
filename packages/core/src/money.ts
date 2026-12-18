/**
 * Strictly deterministic integer-cent monetary arithmetic.
 * Zero floating-point money math: all amounts are stored and computed in integer cents (分).
 */

export type Cents = number;

export function assertCents(value: number, label = "amount"): Cents {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${label} must be a safe integer in cents, got: ${value}`);
  }
  return value;
}

/**
 * Converts a yuan number or decimal string at the IO boundary into exact integer cents (half-up).
 * Examples: 354.05 -> 35405, 1.005 -> 101, "¥699.00" -> 69900.
 */
export function yuanToCents(input: number | string | null | undefined): Cents {
  if (input === null || input === undefined) return 0;
  let str: string;
  if (typeof input === "number") {
    if (!Number.isFinite(input) || input <= 0) return 0;
    str = String(input);
    if (str.includes("e") || str.includes("E")) {
      str = input.toFixed(6);
    }
  } else {
    str = input.replace(/[¥￥,\s元]/g, "").trim();
    if (!str) return 0;
  }

  const neg = str.startsWith("-");
  if (neg) return 0;

  const match = str.match(/^(\d+)(?:\.(\d+))?$/);
  if (!match) return 0;

  const whole = match[1] ?? "0";
  const fracRaw = match[2] ?? "";
  const fracPadded = `${fracRaw}000`;
  const baseCents = Number.parseInt(whole + fracPadded.slice(0, 2), 10);
  if (!Number.isSafeInteger(baseCents)) return 0;

  const thirdDigit = fracPadded.charCodeAt(2) - 48;
  return thirdDigit >= 5 ? baseCents + 1 : baseCents;
}

/** Formats integer cents cleanly as ¥123.45 (or -¥123.45). */
export function formatYuan(cents: Cents): string {
  assertCents(cents, "cents");
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const yuan = Math.floor(abs / 100);
  const rem = abs % 100;
  const text = `¥${yuan}.${String(rem).padStart(2, "0")}`;
  return neg ? `-${text}` : text;
}

/** Exact half-up round(a * b / c) using BigInt to avoid precision loss or overflow. */
export function mulDivHalfUp(a: Cents, b: number, c: number): Cents {
  assertCents(a, "a");
  if (!Number.isFinite(b) || !Number.isFinite(c)) {
    throw new Error(`mulDivHalfUp requires finite b and c, got b=${b}, c=${c}`);
  }
  if (c <= 0 || a === 0 || b === 0) return 0;
  const numInt = Math.trunc(b);
  const denInt = Math.trunc(c);
  if (denInt <= 0) {
    throw new Error(`mulDivHalfUp denominator truncates to non-positive integer: ${c}`);
  }
  if (numInt === 0) return 0;
  const num = BigInt(a) * BigInt(numInt);
  const den = BigInt(denInt);
  const neg = num < 0n;
  const absNum = neg ? -num : num;
  const q = (absNum + den / 2n) / den;
  const signed = neg ? -q : q;
  return assertCents(Number(signed), "mulDivHalfUp result");
}

/**
 * Computes discount cents for a multiplicative rate (e.g., 0.95 for 88VIP 95折 -> 5% discount).
 * Returns { afterCents, discountCents } such that afterCents + discountCents === baseCents.
 */
export function applyMemberRate(
  baseCents: Cents,
  rate: number,
): { afterCents: Cents; discountCents: Cents } {
  assertCents(baseCents, "baseCents");
  if (baseCents <= 0 || !Number.isFinite(rate) || rate <= 0 || rate >= 1) {
    return { afterCents: baseCents, discountCents: 0 };
  }
  const keepBps = Math.round(rate * 10000);
  const afterCents = mulDivHalfUp(baseCents, keepBps, 10000);
  return {
    afterCents,
    discountCents: baseCents - afterCents,
  };
}

/**
 * Exact 1-cent reconciled proportional allocation (Hamilton / largest remainder method).
 * Guarantees sum(result) === totalCents.
 */
export function allocateProportionally(totalCents: Cents, weights: readonly Cents[]): Cents[] {
  assertCents(totalCents, "totalCents");
  const n = weights.length;
  if (n === 0) return [];
  if (totalCents === 0) return weights.map(() => 0);

  const positiveWeights = weights.map((w) => Math.max(0, assertCents(w, "weight")));
  let bigSum = 0n;
  for (const w of positiveWeights) {
    bigSum += BigInt(w);
  }
  if (bigSum <= 0n) {
    const out = weights.map(() => 0);
    out[0] = totalCents;
    return out;
  }

  const sign = totalCents < 0 ? -1 : 1;
  const absTotal = BigInt(Math.abs(totalCents));

  const floors: number[] = [];
  const remainders: Array<{ index: number; rem: bigint; weight: number }> = [];
  let allocated = 0;

  for (let i = 0; i < n; i++) {
    const w = BigInt(positiveWeights[i] ?? 0);
    const prod = absTotal * w;
    const fl = Number(prod / bigSum);
    const rem = prod % bigSum;
    floors.push(fl);
    allocated += fl;
    remainders.push({ index: i, rem, weight: positiveWeights[i] ?? 0 });
  }

  let leftover = Math.abs(totalCents) - allocated;
  remainders.sort((a, b) => {
    if (b.rem !== a.rem) return b.rem > a.rem ? 1 : -1;
    if (b.weight !== a.weight) return b.weight - a.weight;
    return a.index - b.index;
  });

  for (let k = 0; k < leftover && k < remainders.length; k++) {
    const target = remainders[k];
    if (target) {
      floors[target.index] = (floors[target.index] ?? 0) + 1;
    }
  }

  return floors.map((v) => (v === 0 ? 0 : v * sign));
}

export type UnitDimension = "mass" | "volume" | "count";

export interface UnitPriceInfo {
  /** Integer cents per display basis (per 100g, per 100ml, or per 1 count unit). */
  unitPriceCents: Cents;
  /** Normalized basis unit label, e.g. "100g", "100ml", "片", "抽", "粒". */
  basisUnit: string;
  /** Dimension for comparing apples-to-apples ("mass" | "volume" | "count"). */
  dimension: UnitDimension;
  /** Normalized base unit ("g" | "ml" | count unit string). */
  baseUnit: string;
  /** Quantity converted to baseUnit (e.g. 1 kg -> 1000, 1 斤 -> 500). */
  normalizedQuantity: number;
  /** Formatted display string such as "¥5.00/100g", "¥2.00/100ml", "¥0.10/片". */
  displayText: string;
}

/** Parses a positive finite number into an exact rational num/den using BigInt (zero float drift). */
function toExactRational(value: number): { num: bigint; den: bigint } | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  let str = Number.isInteger(value) ? String(value) : value.toFixed(6);
  if (str.includes(".")) {
    str = str.replace(/0+$/, "").replace(/\.$/, "");
  }
  const match = str.match(/^(\d+)(?:\.(\d+))?$/);
  if (!match) return null;
  const whole = match[1] ?? "0";
  const frac = match[2] ?? "";
  const num = BigInt(whole + frac);
  if (num <= 0n) return null;
  const den = 10n ** BigInt(frac.length);
  return { num, den };
}

/** Exact half-up division for non-negative BigInt numerator and positive BigInt denominator. */
function divHalfUpBigInt(num: bigint, den: bigint): bigint {
  return (num * 2n + den) / (den * 2n);
}

interface NormalizedUnitSpec {
  dimension: UnitDimension;
  baseUnit: string;
  basisUnit: string;
  /** Multiplier from input unit to baseUnit (e.g., kg->g is 1000n, 斤->g is 500n). */
  toBaseFactor: bigint;
  /** Display scale in baseUnit (e.g., 100n for 100g / 100ml, 1n for count units). */
  displayScale: bigint;
}

function resolveUnitSpec(rawUnit: string): NormalizedUnitSpec | null {
  const trimmed = rawUnit.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();

  // Mass -> base g, display ¥/100g
  if (lower === "g" || trimmed === "克") {
    return { dimension: "mass", baseUnit: "g", basisUnit: "100g", toBaseFactor: 1n, displayScale: 100n };
  }
  if (lower === "kg" || trimmed === "千克" || trimmed === "公斤") {
    return { dimension: "mass", baseUnit: "g", basisUnit: "100g", toBaseFactor: 1000n, displayScale: 100n };
  }
  if (trimmed === "斤") {
    return { dimension: "mass", baseUnit: "g", basisUnit: "100g", toBaseFactor: 500n, displayScale: 100n };
  }
  if (trimmed === "两") {
    return { dimension: "mass", baseUnit: "g", basisUnit: "100g", toBaseFactor: 50n, displayScale: 100n };
  }

  // Volume -> base ml, display ¥/100ml
  if (lower === "ml" || trimmed === "毫升") {
    return { dimension: "volume", baseUnit: "ml", basisUnit: "100ml", toBaseFactor: 1n, displayScale: 100n };
  }
  if (lower === "l" || trimmed === "升") {
    return { dimension: "volume", baseUnit: "ml", basisUnit: "100ml", toBaseFactor: 1000n, displayScale: 100n };
  }

  // Count units (片/抽/粒/etc.) kept as-is, display ¥/<unit>
  return {
    dimension: "count",
    baseUnit: trimmed,
    basisUnit: trimmed,
    toBaseFactor: 1n,
    displayScale: 1n,
  };
}

/**
 * Deterministic BigInt half-up integer unit price calculator.
 * Normalizes kg->g, 斤->500g, L->ml and keeps count units (片/抽/粒) as-is.
 * Displays ¥/100g, ¥/100ml, or ¥/<countUnit>.
 */
export function computeUnitPrice(
  netPriceCents: Cents,
  unitQuantity?: number,
  unit?: string,
): UnitPriceInfo | undefined {
  if (unitQuantity === undefined || unit === undefined) return undefined;
  assertCents(netPriceCents, "netPriceCents");
  if (netPriceCents < 0) return undefined;

  const qty = toExactRational(unitQuantity);
  if (!qty) return undefined;
  const spec = resolveUnitSpec(unit);
  if (!spec) return undefined;

  // totalBase = (qty.num * toBaseFactor) / qty.den
  // unitPriceCents = round_half_up(netPriceCents * displayScale / totalBase)
  //                = round_half_up((netPriceCents * displayScale * qty.den) / (qty.num * toBaseFactor))
  const numerator = BigInt(netPriceCents) * spec.displayScale * qty.den;
  const denominator = qty.num * spec.toBaseFactor;
  if (denominator <= 0n) return undefined;

  const rounded = divHalfUpBigInt(numerator, denominator);
  const unitPriceCents = Number(rounded);
  if (!Number.isSafeInteger(unitPriceCents)) return undefined;

  const normalizedQuantity = Number(qty.num * spec.toBaseFactor) / Number(qty.den);

  return {
    unitPriceCents,
    basisUnit: spec.basisUnit,
    dimension: spec.dimension,
    baseUnit: spec.baseUnit,
    normalizedQuantity,
    displayText: `${formatYuan(unitPriceCents)}/${spec.basisUnit}`,
  };
}

/** Computes wallet staleness info (default stale threshold: 120 minutes). */
export function assessWalletFreshness(
  syncedAt?: string,
  now: Date = new Date(),
  staleThresholdMinutes = 120,
): { walletSyncedMinutesAgo: number | null; walletStale: boolean } {
  if (!syncedAt) return { walletSyncedMinutesAgo: null, walletStale: true };
  const parsed = Date.parse(syncedAt);
  if (Number.isNaN(parsed)) return { walletSyncedMinutesAgo: null, walletStale: true };
  const diffMs = Math.max(0, now.getTime() - parsed);
  const minutes = Math.floor(diffMs / 60000);
  return {
    walletSyncedMinutesAgo: minutes,
    walletStale: minutes > staleThresholdMinutes,
  };
}

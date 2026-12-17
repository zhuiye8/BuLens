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
  if (c <= 0 || a === 0 || b === 0) return 0;
  const num = BigInt(a) * BigInt(Math.trunc(b));
  const den = BigInt(Math.trunc(c));
  const neg = num < 0n;
  const absNum = neg ? -num : num;
  const q = (absNum + den / 2n) / den;
  const signed = neg ? -q : q;
  return Number(signed);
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
  const sumW = positiveWeights.reduce((acc, w) => acc + w, 0);
  if (sumW <= 0) {
    const out = weights.map(() => 0);
    out[0] = totalCents;
    return out;
  }

  const sign = totalCents < 0 ? -1 : 1;
  const absTotal = BigInt(Math.abs(totalCents));
  const bigSum = BigInt(sumW);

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

  return floors.map((v) => v * sign);
}

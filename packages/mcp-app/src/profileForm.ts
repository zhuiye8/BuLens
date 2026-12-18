import type { ProfileDraft } from "./state.js";

export interface NumericFieldSpec {
  key: string;
  label: string;
  min: number;
  max: number;
  strictPositive?: boolean;
  integer?: boolean;
}

export const DEMOGRAPHICS_NUMERIC_SPECS: Record<string, NumericFieldSpec> = {
  age: { key: "age", label: "年龄", min: 0, max: 130, integer: true },
  heightCm: { key: "heightCm", label: "身高 (cm)", min: 1, max: 260, strictPositive: true },
  weightKg: { key: "weightKg", label: "体重 (kg)", min: 1, max: 300, strictPositive: true },
  footLengthCm: { key: "footLengthCm", label: "脚长 (cm)", min: 1, max: 45, strictPositive: true },
  shoulderCm: { key: "shoulderCm", label: "肩宽 (cm)", min: 1, max: 100, strictPositive: true },
  chestCm: { key: "chestCm", label: "胸围 (cm)", min: 1, max: 200, strictPositive: true },
  waistCm: { key: "waistCm", label: "腰围 (cm)", min: 1, max: 200, strictPositive: true },
  hipCm: { key: "hipCm", label: "臀围 (cm)", min: 1, max: 200, strictPositive: true },
  pantsLengthCm: { key: "pantsLengthCm", label: "习惯裤长 (cm)", min: 1, max: 160, strictPositive: true },
};

export function splitTags(raw: string): string[] {
  return raw
    .split(/[,，、;\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function splitLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function captureProfileDraftFromForm(form: HTMLFormElement): ProfileDraft {
  const fd = new FormData(form);
  const str = (name: string) => String(fd.get(name) ?? "");
  return {
    displayName: str("displayName"),
    relation: str("relation") || "family",
    demographics: {
      gender: str("gender"),
      age: str("age"),
      region: str("region"),
      heightCm: str("heightCm"),
      weightKg: str("weightKg"),
      shoeSize: str("shoeSize"),
      footLengthCm: str("footLengthCm"),
      footType: str("footType"),
      shoulderCm: str("shoulderCm"),
      chestCm: str("chestCm"),
      waistCm: str("waistCm"),
      hipCm: str("hipCm"),
      pantsLengthCm: str("pantsLengthCm"),
      bodyType: str("bodyType"),
    },
    principlesText: str("principles"),
    preferredChannelsText: str("preferredChannels"),
    trustedBrandsText: str("trustedBrands"),
    globalRules: {
      avoidBrandsText: str("avoidBrands"),
      bannedKeywordsText: str("bannedKeywords"),
      minTrustTier: str("minTrustTier"),
    },
    style: {
      preferredColorsText: str("preferredColors"),
      avoidStyleTagsText: str("avoidStyleTags"),
      targetVibe: str("targetVibe"),
      existingWardrobeText: str("existingWardrobe"),
    },
    laundry: {
      machineWashOnly: fd.get("machineWashOnly") === "on",
      usesDryer: fd.get("usesDryer") === "on",
      notes: str("laundryNotes"),
    },
    notes: str("notes"),
    setActiveOnCreate: fd.get("setActiveOnCreate") === "on",
  };
}

export type BuildPatchResult =
  | { ok: true; patch: Record<string, any>; unset: string[] }
  | { ok: false; error: string };

function parseValidatedNum(
  raw: string,
  spec: NumericFieldSpec,
): { ok: true; value: number | undefined } | { ok: false; error: string } {
  const s = raw.trim();
  if (!s) return { ok: true, value: undefined };
  const n = Number(s);
  if (!Number.isFinite(n)) {
    return { ok: false, error: `${spec.label} 必须是有效数字（如需清空请留空）。` };
  }
  if (spec.strictPositive && n <= 0) {
    return { ok: false, error: `${spec.label} 必须大于 0（如需清空该项请直接留空）。` };
  }
  if (n < spec.min || n > spec.max) {
    return { ok: false, error: `${spec.label} 应在 ${spec.min}–${spec.max} 范围内。` };
  }
  if (spec.integer && !Number.isInteger(n)) {
    return { ok: false, error: `${spec.label} 必须为整数。` };
  }
  return { ok: true, value: spec.integer ? Math.trunc(n) : n };
}

export function buildPatchAndUnsetFromForm(
  fd: FormData,
  existing: Record<string, any> | undefined,
): BuildPatchResult {
  const patch: Record<string, any> = {};
  const unset: string[] = [];

  const setOrUnsetScalar = (
    containerKey: string | null,
    fieldKey: string,
    newVal: string | number | undefined,
    oldVal: unknown,
  ) => {
    const dotted = containerKey ? `${containerKey}.${fieldKey}` : fieldKey;
    if (newVal === undefined || newVal === "") {
      if (oldVal !== undefined && oldVal !== "") {
        unset.push(dotted);
      }
      return;
    }
    if (newVal !== oldVal) {
      if (containerKey) {
        patch[containerKey] = patch[containerKey] || {};
        patch[containerKey][fieldKey] = newVal;
      } else {
        patch[fieldKey] = newVal;
      }
    }
  };

  const setOrUnsetArray = (
    containerKey: string | null,
    fieldKey: string,
    newArr: string[],
    oldArr: unknown,
  ) => {
    const dotted = containerKey ? `${containerKey}.${fieldKey}` : fieldKey;
    const prev = Array.isArray(oldArr) ? oldArr : undefined;
    if (newArr.length === 0) {
      if (prev && prev.length > 0) {
        unset.push(dotted);
      }
      return;
    }
    if (JSON.stringify(newArr) !== JSON.stringify(prev ?? [])) {
      if (containerKey) {
        patch[containerKey] = patch[containerKey] || {};
        patch[containerKey][fieldKey] = newArr;
      } else {
        patch[fieldKey] = newArr;
      }
    }
  };

  const displayName = String(fd.get("displayName") || "").trim();
  if (!displayName) {
    return { ok: false, error: "请填写成员称呼。" };
  }
  const relation = String(fd.get("relation") || "family");
  if (!existing || displayName !== existing.displayName) patch.displayName = displayName;
  if (!existing || relation !== existing.relation) patch.relation = relation;

  const prevDemo = existing?.demographics || {};
  for (const [key, spec] of Object.entries(DEMOGRAPHICS_NUMERIC_SPECS)) {
    const parsed = parseValidatedNum(String(fd.get(key) || ""), spec);
    if (!parsed.ok) return parsed;
    setOrUnsetScalar("demographics", key, parsed.value, prevDemo[key]);
  }

  setOrUnsetScalar("demographics", "gender", String(fd.get("gender") || "").trim() || undefined, prevDemo.gender);
  setOrUnsetScalar("demographics", "region", String(fd.get("region") || "").trim() || undefined, prevDemo.region);
  setOrUnsetScalar("demographics", "shoeSize", String(fd.get("shoeSize") || "").trim() || undefined, prevDemo.shoeSize);
  setOrUnsetScalar("demographics", "footType", String(fd.get("footType") || "").trim() || undefined, prevDemo.footType);
  setOrUnsetScalar("demographics", "bodyType", String(fd.get("bodyType") || "").trim() || undefined, prevDemo.bodyType);

  setOrUnsetArray(null, "principles", splitLines(String(fd.get("principles") || "")), existing?.principles);
  setOrUnsetArray(null, "preferredChannels", splitTags(String(fd.get("preferredChannels") || "")), existing?.preferredChannels);
  setOrUnsetArray(null, "trustedBrands", splitTags(String(fd.get("trustedBrands") || "")), existing?.trustedBrands);

  const prevGlobal = existing?.globalRules || {};
  setOrUnsetArray("globalRules", "avoidBrands", splitTags(String(fd.get("avoidBrands") || "")), prevGlobal.avoidBrands);
  setOrUnsetArray("globalRules", "bannedKeywords", splitTags(String(fd.get("bannedKeywords") || "")), prevGlobal.bannedKeywords);
  setOrUnsetScalar("globalRules", "minTrustTier", String(fd.get("minTrustTier") || "").trim() || undefined, prevGlobal.minTrustTier);

  const prevStyle = existing?.style || {};
  setOrUnsetScalar("style", "targetVibe", String(fd.get("targetVibe") || "").trim() || undefined, prevStyle.targetVibe);
  setOrUnsetArray("style", "existingWardrobe", splitLines(String(fd.get("existingWardrobe") || "")), prevStyle.existingWardrobe);
  setOrUnsetArray("style", "preferredColors", splitTags(String(fd.get("preferredColors") || "")), prevStyle.preferredColors);
  setOrUnsetArray("style", "avoidStyleTags", splitTags(String(fd.get("avoidStyleTags") || "")), prevStyle.avoidStyleTags);

  const prevLaundry = existing?.laundry;
  const machineWashChecked = fd.get("machineWashOnly") === "on";
  const usesDryerChecked = fd.get("usesDryer") === "on";
  const laundryNotes = String(fd.get("laundryNotes") || "").trim() || undefined;
  const hasAnyLaundryInput = machineWashChecked || usesDryerChecked || Boolean(laundryNotes);
  if (prevLaundry || hasAnyLaundryInput) {
    if (machineWashChecked !== Boolean(prevLaundry?.machineWashOnly)) {
      patch.laundry = patch.laundry || {};
      patch.laundry.machineWashOnly = machineWashChecked;
    }
    if (usesDryerChecked !== Boolean(prevLaundry?.usesDryer)) {
      patch.laundry = patch.laundry || {};
      patch.laundry.usesDryer = usesDryerChecked;
    }
    setOrUnsetScalar("laundry", "notes", laundryNotes, prevLaundry?.notes);
  }

  setOrUnsetScalar(null, "notes", String(fd.get("notes") || "").trim() || undefined, existing?.notes);

  return { ok: true, patch, unset };
}

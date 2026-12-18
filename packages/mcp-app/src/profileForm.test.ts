import { describe, expect, it } from "vitest";
import { buildPatchAndUnsetFromForm } from "./profileForm.js";

function makeFormData(entries: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) {
    fd.set(k, v);
  }
  return fd;
}

describe("MCP App profileForm (buildPatchAndUnsetFromForm)", () => {
  it("preserves non-standard demographics.gender and avoids silent unset on unrelated edits", () => {
    const existing = {
      id: "mom",
      displayName: "妈妈",
      relation: "family",
      demographics: { gender: "male", heightCm: 162, age: 58 },
      notes: "旧备注",
    };

    const fd = makeFormData({
      displayName: "妈妈",
      relation: "family",
      gender: "male",
      age: "58",
      heightCm: "162",
      notes: "新备注",
    });

    const res = buildPatchAndUnsetFromForm(fd, existing);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.patch).toEqual({ notes: "新备注" });
    expect(res.unset).toEqual([]);
  });

  it("rejects zero, negative, and out-of-range numeric inputs instead of silently unsetting existing measurements", () => {
    const existing = {
      id: "me",
      displayName: "我自己",
      relation: "self",
      demographics: { heightCm: 172, weightKg: 70 },
    };

    const zeroHeight = buildPatchAndUnsetFromForm(
      makeFormData({ displayName: "我自己", relation: "self", heightCm: "0", weightKg: "70" }),
      existing,
    );
    expect(zeroHeight.ok).toBe(false);
    if (!zeroHeight.ok) {
      expect(zeroHeight.error).toContain("身高");
      expect(zeroHeight.error).toContain("大于 0");
    }

    const negWeight = buildPatchAndUnsetFromForm(
      makeFormData({ displayName: "我自己", relation: "self", heightCm: "172", weightKg: "-5" }),
      existing,
    );
    expect(negWeight.ok).toBe(false);

    const overMax = buildPatchAndUnsetFromForm(
      makeFormData({ displayName: "我自己", relation: "self", heightCm: "280", weightKg: "70" }),
      existing,
    );
    expect(overMax.ok).toBe(false);
    if (!overMax.ok) {
      expect(overMax.error).toContain("1–260");
    }
  });

  it("explicitly unsets fields when cleared to empty string and allows age = 0", () => {
    const existing = {
      id: "baby",
      displayName: "宝宝",
      relation: "family",
      demographics: { age: 1, heightCm: 75, region: "上海" },
      trustedBrands: ["松下"],
      globalRules: { minTrustTier: "T1", avoidBrands: ["杂牌"] },
    };

    const res = buildPatchAndUnsetFromForm(
      makeFormData({
        displayName: "宝宝",
        relation: "family",
        age: "0",
        heightCm: "",
        region: "",
        trustedBrands: "",
        minTrustTier: "",
        avoidBrands: "",
      }),
      existing,
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.patch).toEqual({ demographics: { age: 0 } });
    expect(res.unset.sort()).toEqual([
      "demographics.heightCm",
      "demographics.region",
      "globalRules.avoidBrands",
      "globalRules.minTrustTier",
      "trustedBrands",
    ]);
  });
});

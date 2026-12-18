import { z } from "zod";
import {
  CandidateAuditInputSchema,
  CheckoutItemInputSchema,
  MemberRelationSchema,
  MissionOutcomeSchema,
  MissionPatchSchema,
  MissionStatusSchema,
  PlatformSchema,
  ProfilePatchSchema,
  ProfileUnsetPathSchema,
  ProposalSourceSchema,
  ThresholdBaselineModeSchema,
  TrustTierSchema,
  WalletSnapshotSchema,
} from "@buylens/core";

/**
 * Recursively clones a Zod schema tree so no two fields within a single tool's
 * inputSchema share the same JS schema instance. This prevents `zod-to-json-schema`
 * from emitting relative `#/properties/...` `$ref` pointers (and invalid `$ref` +
 * sibling `description` combinations) that break strict Gemini function-calling converters.
 */
export function cloneZodSchema<T extends z.ZodTypeAny>(schema: T): T {
  const def = (schema as unknown as { _def: Record<string, unknown> })._def;
  const typeName = def?.typeName as string | undefined;

  let cloned: z.ZodTypeAny;
  switch (typeName) {
    case "ZodObject": {
      const obj = schema as unknown as z.AnyZodObject;
      const rawShape = obj.shape;
      const newShape: Record<string, z.ZodTypeAny> = {};
      for (const [k, v] of Object.entries(rawShape)) {
        newShape[k] = cloneZodSchema(v as z.ZodTypeAny);
      }
      let next: z.AnyZodObject = z.object(newShape);
      if (def.unknownKeys === "strict") next = next.strict();
      else if (def.unknownKeys === "passthrough") next = next.passthrough();
      if (def.catchall && (def.catchall as z.ZodTypeAny)._def.typeName !== "ZodNever") {
        next = next.catchall(cloneZodSchema(def.catchall as z.ZodTypeAny));
      }
      cloned = next;
      break;
    }
    case "ZodArray": {
      const arr = schema as unknown as z.ZodArray<z.ZodTypeAny>;
      const elem = cloneZodSchema(arr._def.type);
      const nextDef = {
        ...arr._def,
        type: elem,
      };
      cloned = new z.ZodArray(nextDef);
      break;
    }
    case "ZodOptional": {
      const opt = schema as unknown as z.ZodOptional<z.ZodTypeAny>;
      cloned = cloneZodSchema(opt._def.innerType).optional();
      break;
    }
    case "ZodNullable": {
      const nul = schema as unknown as z.ZodNullable<z.ZodTypeAny>;
      cloned = cloneZodSchema(nul._def.innerType).nullable();
      break;
    }
    case "ZodDefault": {
      const d = schema as unknown as z.ZodDefault<z.ZodTypeAny>;
      cloned = new z.ZodDefault({
        ...d._def,
        innerType: cloneZodSchema(d._def.innerType),
      });
      break;
    }
    case "ZodEffects": {
      const eff = schema as unknown as z.ZodEffects<z.ZodTypeAny>;
      cloned = new z.ZodEffects({
        ...eff._def,
        schema: cloneZodSchema(eff._def.schema),
      });
      break;
    }
    case "ZodRecord": {
      const rec = schema as unknown as z.ZodRecord<z.KeySchema, z.ZodTypeAny>;
      cloned = new z.ZodRecord({
        ...rec._def,
        keyType: cloneZodSchema(rec._def.keyType) as z.KeySchema,
        valueType: cloneZodSchema(rec._def.valueType),
      });
      break;
    }
    case "ZodUnion": {
      const uni = schema as unknown as z.ZodUnion<[z.ZodTypeAny, ...z.ZodTypeAny[]]>;
      const opts = uni._def.options.map((o) => cloneZodSchema(o)) as [
        z.ZodTypeAny,
        ...z.ZodTypeAny[],
      ];
      cloned = new z.ZodUnion({
        ...uni._def,
        options: opts,
      });
      break;
    }
    case "ZodEnum": {
      const en = schema as unknown as z.ZodEnum<[string, ...string[]]>;
      cloned = z.enum([...en._def.values] as [string, ...string[]]);
      break;
    }
    case "ZodString": {
      const str = schema as unknown as z.ZodString;
      cloned = new z.ZodString({
        ...str._def,
        checks: [...str._def.checks],
      });
      break;
    }
    case "ZodNumber": {
      const num = schema as unknown as z.ZodNumber;
      cloned = new z.ZodNumber({
        ...num._def,
        checks: [...num._def.checks],
      });
      break;
    }
    case "ZodBoolean": {
      const bool = schema as unknown as z.ZodBoolean;
      cloned = new z.ZodBoolean({ ...bool._def });
      break;
    }
    case "ZodLiteral": {
      const lit = schema as unknown as z.ZodLiteral<z.Primitive>;
      cloned = new z.ZodLiteral({ ...lit._def });
      break;
    }
    default: {
      cloned = schema;
      break;
    }
  }

  if (typeof def?.description === "string" && cloned !== schema) {
    cloned = cloned.describe(def.description);
  }
  return cloned as T;
}

/**
 * Gemini-safe CandidateAuditInputSchema: uses described union branches on `specs` so
 * `zod-to-json-schema` emits `anyOf` instead of multi-type `type: ["string","number","boolean"]`,
 * and clones all nested schemas so zero `$ref` pointers are emitted.
 */
export function createCandidateAuditInputSchema() {
  const base = cloneZodSchema(CandidateAuditInputSchema);
  return base.extend({
    specs: z
      .record(
        z.string(),
        z.union([z.string().max(200), z.number(), z.boolean()]),
      )
      .optional(),
  });
}

export const freshPlatformSchema = () => cloneZodSchema(PlatformSchema);
export const freshTrustTierSchema = () => cloneZodSchema(TrustTierSchema);
export const freshMemberRelationSchema = () => cloneZodSchema(MemberRelationSchema);
export const freshMissionStatusSchema = () => cloneZodSchema(MissionStatusSchema);
export const freshMissionOutcomeSchema = () => cloneZodSchema(MissionOutcomeSchema);
export const freshMissionPatchSchema = () => cloneZodSchema(MissionPatchSchema);
export const freshProfilePatchSchema = () => cloneZodSchema(ProfilePatchSchema);
export const freshProfileUnsetPathSchema = () => cloneZodSchema(ProfileUnsetPathSchema);
export const freshProposalSourceSchema = () => cloneZodSchema(ProposalSourceSchema);
export const freshThresholdBaselineModeSchema = () => cloneZodSchema(ThresholdBaselineModeSchema);
export const freshWalletSnapshotSchema = () => cloneZodSchema(WalletSnapshotSchema);
export const freshCheckoutItemInputSchema = () => cloneZodSchema(CheckoutItemInputSchema);

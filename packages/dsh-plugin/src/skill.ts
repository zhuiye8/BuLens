import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Context } from "@deepseek-ai/cordis";
import {
  BUNDLED_SKILL_RANK,
  type SkillCandidate,
  type SkillDefinition,
  type SkillProvider,
} from "@deepseek-ai/dsh-skill";

export const name = "curato-skill";
export const inject = ["skills"];

export const SHOPPING_PILOT_SKILL_NAME = "shopping-pilot" as const;
export const SHOPPING_PILOT_PROVIDER_NAME = "curato-shopping-pilot" as const;

const SKILL_DESCRIPTION =
  "Hands-free, low-token all-category personal shopping workflow powered by Curato (BuyLens v2) MCP in DeepSeek Harness. Supports Step 0 open-web anti-astroturfing discovery, 3-layer memory (L1 long-term profile with native curato_review_proposal approval, L2 missions, L3 live wallets), 6-step funnel selection, deterministic cross-store auditing, and 0-token multi-order checkout optimization.";

const ASSETS_DIR_URL = new URL("../assets/", import.meta.url);
const SKILL_BODY_URL = new URL("../assets/shopping-pilot.md", import.meta.url);

export function createShoppingPilotSkillProvider(
  bodyUrl: URL = SKILL_BODY_URL,
  assetsDirUrl: URL = ASSETS_DIR_URL,
): SkillProvider {
  const bodyPath = fileURLToPath(bodyUrl);
  const assetsDirPath = fileURLToPath(assetsDirUrl);

  const summary = {
    path: bodyPath,
    name: SHOPPING_PILOT_SKILL_NAME,
    description: SKILL_DESCRIPTION,
    invocation: {
      modelInvocable: true,
      userInvocable: true,
    },
    source: "bundled" as const,
    provider: SHOPPING_PILOT_PROVIDER_NAME,
    resourceBase: {
      kind: "directory" as const,
      path: assetsDirPath,
    },
  };

  const candidate: SkillCandidate = {
    ...summary,
    rank: BUNDLED_SKILL_RANK,
    locator: bodyPath,
  };

  return {
    name: SHOPPING_PILOT_PROVIDER_NAME,
    list: () => Promise.resolve([candidate]),
    get: async (requested): Promise<SkillDefinition | undefined> => {
      if (requested.name !== SHOPPING_PILOT_SKILL_NAME) {
        return undefined;
      }
      const content = await readFile(bodyUrl, "utf8");
      return {
        ...summary,
        content,
      };
    },
  };
}

export function apply(ctx: Context): void {
  ctx.skills.registerProvider(() => createShoppingPilotSkillProvider());
}

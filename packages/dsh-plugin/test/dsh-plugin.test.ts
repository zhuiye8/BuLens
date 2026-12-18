import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import YAML from "yaml";
import type { Context } from "@deepseek-ai/cordis";
import { BUNDLED_SKILL_RANK } from "@deepseek-ai/dsh-skill";
import type { ToolDefinition, ToolRunContext } from "@deepseek-ai/dsh-tools";
import type { AskUserQuestionAnswer, AskUserQuestionRequest } from "@deepseek-ai/dsh-user-questions";
import { ProfileStore, ShoppingLedger, type ProfileProposal } from "@buylens/core";
import {
  APPROVE_OPTION_LABEL,
  QUESTION_ID,
  REJECT_OPTION_LABEL,
  apply as applyHost,
  assertMcpServerBuilt,
  createReviewProposalTool,
  formatProposalDiffMarkdown,
  parseApprovalAnswer,
  resolveBuyLensPaths,
} from "../src/index.js";
import {
  SHOPPING_PILOT_PROVIDER_NAME,
  SHOPPING_PILOT_SKILL_NAME,
  apply as applySkill,
  createShoppingPilotSkillProvider,
} from "../src/skill.js";

const PACKAGE_DIR = path.resolve(import.meta.dirname, "..");

const tempDirs: string[] = [];

function createTempDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "curato-dsh-plugin-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createMockExec(overrides: Partial<ToolRunContext> = {}): ToolRunContext {
  const controller = new AbortController();
  return {
    callId: "call_test_1" as ToolRunContext["callId"],
    rootCallId: "call_test_1" as ToolRunContext["rootCallId"],
    token: Symbol("tool-exec") as ToolRunContext["token"],
    name: "curato_review_proposal",
    arguments: {},
    agent: { id: "agent_root_1" } as unknown as NonNullable<ToolRunContext["agent"]>,
    signal: controller.signal,
    deferContext: vi.fn(),
    concludeTurn: vi.fn(),
    ...overrides,
  };
}

function createMockCtx(
  askImpl: (request: AskUserQuestionRequest) => Promise<AskUserQuestionAnswer>,
): {
  ctx: Context;
  registeredTools: ToolDefinition[];
  askSpy: ReturnType<typeof vi.fn>;
} {
  const registeredTools: ToolDefinition[] = [];
  const askSpy = vi.fn(askImpl);
  const ctx = {
    tools: {
      register: vi.fn((tool: ToolDefinition) => {
        registeredTools.push(tool);
        return () => {};
      }),
    },
    userQuestions: {
      ask: askSpy,
    },
  } as unknown as Context;
  return { ctx, registeredTools, askSpy };
}

function seedPendingProposal(
  dataDir: string,
  options: {
    memberId?: string;
    principle?: string;
    brand?: string;
    source?: "chat" | "mission";
    missionId?: string;
  } = {},
): { proposal: ProfileProposal; profileStore: ProfileStore } {
  const memberId = options.memberId ?? "me";
  const profileStore = new ProfileStore(dataDir);
  const currentProfile =
    memberId === "me"
      ? profileStore.getProfile("me")
      : profileStore.createProfile({ id: memberId, displayName: memberId, relation: "family" });
  const ledger = new ShoppingLedger(path.join(dataDir, "ledger.db"));
  try {
    const proposal = ledger.createProfileProposal({
      memberId,
      currentProfile,
      patch: {
        ...(options.principle ? { principles: [options.principle] } : {}),
        ...(options.brand ? { trustedBrands: [options.brand] } : {}),
        ...(!options.principle && !options.brand
          ? { principles: ["优先高质价比与透明实测参数"] }
          : {}),
      },
      source: options.source ?? "chat",
      missionId: options.missionId,
    });
    return { proposal, profileStore };
  } finally {
    ledger.close();
  }
}

describe("proposal-review pure helpers", () => {
  it("formats Markdown diff table with metadata and escapes pipe/newline/backslash cleanly", () => {
    const proposal: ProfileProposal = {
      id: "prop_abc123",
      memberId: "me",
      patch: { principles: ["拒绝虚标 | 拒绝套路\n注重售后\\质保"] },
      unset: [],
      diff: [
        {
          path: "notes",
          op: "update",
          before: "旧备注 | A\nB",
          after: "拒绝虚标 | 拒绝套路\n注重售后\\质保",
        },
        {
          path: "globalRules.minTrustTier",
          op: "add",
          before: undefined,
          after: "T2",
        },
      ],
      baseHash: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      source: "mission",
      missionId: "m_fan_01",
      status: "pending",
      createdAt: "2026-12-18T10:00:00.000Z",
    };

    const md = formatProposalDiffMarkdown(proposal);
    expect(md).toContain("prop_abc123");
    expect(md).toContain("`me`");
    expect(md).toContain("m_fan_01");
    expect(md).toContain(proposal.baseHash);
    expect(md).toContain("| 字段路径 | 操作 | 变更前 | 变更后 |");
    expect(md).toContain("\\|");
    expect(md).toContain("↵");
    expect(md).toContain("\\\\");
    expect(md).toContain("| `globalRules.minTrustTier` | 新增 (`add`) | — | T2 |");

    // Every table data row must keep exactly 5 unescaped pipe delimiters (4 columns)
    const tableRows = md
      .split("\n")
      .filter((line) => line.startsWith("| `"));
    expect(tableRows).toHaveLength(2);
    for (const row of tableRows) {
      const unescapedPipes = row.match(/(?<!\\)\|/g) ?? [];
      expect(unescapedPipes).toHaveLength(5);
    }
  });

  it("enforces strict fail-closed parsing in parseApprovalAnswer", () => {
    expect(
      parseApprovalAnswer({
        answers: [{ id: QUESTION_ID, selected: [APPROVE_OPTION_LABEL] }],
      }),
    ).toEqual({ decision: "accept" });

    expect(
      parseApprovalAnswer({
        answers: [{ id: QUESTION_ID, selected: [REJECT_OPTION_LABEL] }],
      }),
    ).toEqual({ decision: "reject" });

    // Skipped
    expect(
      parseApprovalAnswer({
        answers: [{ id: QUESTION_ID, selected: [] }],
      }),
    ).toEqual({ decision: "pending", reason: "USER_SKIPPED" });

    // Custom text even with approve option selected -> fail closed!
    expect(
      parseApprovalAnswer({
        answers: [
          {
            id: QUESTION_ID,
            selected: [APPROVE_OPTION_LABEL],
            custom: "请先去掉第二个品牌",
          },
        ],
      }),
    ).toEqual({
      decision: "pending",
      reason: "CUSTOM_FEEDBACK",
      custom: "请先去掉第二个品牌",
      selected: [APPROVE_OPTION_LABEL],
    });

    // Multiple options selected -> fail closed
    expect(
      parseApprovalAnswer({
        answers: [
          {
            id: QUESTION_ID,
            selected: [APPROVE_OPTION_LABEL, REJECT_OPTION_LABEL],
          },
        ],
      }),
    ).toEqual({
      decision: "pending",
      reason: "UNRECOGNIZED_SELECTION",
      selected: [APPROVE_OPTION_LABEL, REJECT_OPTION_LABEL],
    });

    // Missing answer id -> fail closed
    expect(parseApprovalAnswer({ answers: [] })).toEqual({
      decision: "pending",
      reason: "MISSING_ANSWER",
    });
  });
});

describe("curato_review_proposal host tool", () => {
  it("registers via apply() and exposes NO model-supplied accept parameter", () => {
    const { ctx, registeredTools } = createMockCtx(async () => ({ answers: [] }));
    applyHost(ctx, {});
    expect(registeredTools).toHaveLength(1);
    const tool = registeredTools[0]!;
    expect(tool.name).toBe("curato_review_proposal");
    const props = (tool.parameters as { properties?: Record<string, unknown> }).properties ?? {};
    expect(Object.keys(props).sort()).toEqual(["memberId", "proposalId"]);
    expect("accept" in props).toBe(false);
    expect("decision" in props).toBe(false);
  });

  it("approves pending proposal via blocking userQuestions.ask and writes YAML", async () => {
    const dataDir = createTempDataDir();
    const { proposal, profileStore } = seedPendingProposal(dataDir, {
      principle: "优先静音无刷电机",
    });

    const { ctx, askSpy } = createMockCtx(async () => ({
      answers: [{ id: QUESTION_ID, selected: [APPROVE_OPTION_LABEL] }],
    }));

    const tool = createReviewProposalTool(ctx, { dataDir });
    const exec = createMockExec();
    const result = (await tool.execute({ proposalId: proposal.id }, exec)) as Record<
      string,
      unknown
    >;

    expect(result.status).toBe("ACCEPTED");
    expect(result.proposalStatus).toBe("accepted");
    expect(result.proposalId).toBe(proposal.id);

    // Verify blocking ask contract: no wait, no timeoutMs, exact 2 options, Markdown diff detail
    expect(askSpy).toHaveBeenCalledTimes(1);
    const askReq = askSpy.mock.calls[0]![0] as AskUserQuestionRequest;
    expect("wait" in askReq).toBe(false);
    expect("timeoutMs" in askReq).toBe(false);
    expect(askReq.agent).toBe(exec.agent);
    expect(askReq.signal).toBe(exec.signal);
    expect(askReq.questions).toHaveLength(1);
    expect(askReq.questions[0]!.detail).toContain(proposal.baseHash);
    expect(askReq.questions[0]!.options?.map((o) => o.label)).toEqual([
      APPROVE_OPTION_LABEL,
      REJECT_OPTION_LABEL,
    ]);

    // Verify YAML updated and SQLite marked accepted
    const updatedProfile = profileStore.getProfile("me");
    expect(updatedProfile.principles).toContain("优先静音无刷电机");

    const ledger = new ShoppingLedger(path.join(dataDir, "ledger.db"));
    try {
      expect(ledger.getProposal(proposal.id)?.status).toBe("accepted");
    } finally {
      ledger.close();
    }
  });

  it("rejects pending proposal and keeps YAML untouched", async () => {
    const dataDir = createTempDataDir();
    const { proposal, profileStore } = seedPendingProposal(dataDir, {
      brand: "拒绝写入的品牌",
    });

    const { ctx } = createMockCtx(async () => ({
      answers: [{ id: QUESTION_ID, selected: [REJECT_OPTION_LABEL] }],
    }));

    const tool = createReviewProposalTool(ctx, { dataDir });
    const result = (await tool.execute({ proposalId: proposal.id }, createMockExec())) as Record<
      string,
      unknown
    >;

    expect(result.status).toBe("REJECTED");
    expect(result.proposalStatus).toBe("rejected");
    expect(profileStore.getProfile("me").trustedBrands ?? []).not.toContain("拒绝写入的品牌");

    const ledger = new ShoppingLedger(path.join(dataDir, "ledger.db"));
    try {
      expect(ledger.getProposal(proposal.id)?.status).toBe("rejected");
    } finally {
      ledger.close();
    }
  });

  it("keeps proposal pending when user skips or enters custom feedback", async () => {
    const dataDir = createTempDataDir();
    const { proposal, profileStore } = seedPendingProposal(dataDir, {
      principle: "待讨论原则",
    });

    // Skip
    const skipMock = createMockCtx(async () => ({
      answers: [{ id: QUESTION_ID, selected: [] }],
    }));
    const skipTool = createReviewProposalTool(skipMock.ctx, { dataDir });
    const skipRes = (await skipTool.execute(
      { proposalId: proposal.id },
      createMockExec(),
    )) as Record<string, unknown>;
    expect(skipRes.status).toBe("PENDING_NO_DECISION");
    expect(skipRes.reason).toBe("USER_SKIPPED");
    expect(skipRes.proposalStatus).toBe("pending");

    // Custom feedback
    const customMock = createMockCtx(async () => ({
      answers: [{ id: QUESTION_ID, selected: [], custom: "改成仅限家电品类" }],
    }));
    const customTool = createReviewProposalTool(customMock.ctx, { dataDir });
    const customRes = (await customTool.execute(
      { proposalId: proposal.id },
      createMockExec(),
    )) as Record<string, unknown>;
    expect(customRes.status).toBe("PENDING_USER_FEEDBACK");
    expect(customRes.customFeedback).toBe("改成仅限家电品类");
    expect(customRes.proposalStatus).toBe("pending");

    expect(profileStore.getProfile("me").principles ?? []).not.toContain("待讨论原则");
    const ledger = new ShoppingLedger(path.join(dataDir, "ledger.db"));
    try {
      expect(ledger.getProposal(proposal.id)?.status).toBe("pending");
    } finally {
      ledger.close();
    }
  });

  it("returns STALE_BASE_HASH with reDiff when YAML changed before approval", async () => {
    const dataDir = createTempDataDir();
    const { proposal, profileStore } = seedPendingProposal(dataDir, {
      principle: "新原则A",
    });

    // Mutate YAML externally so baseHash goes stale
    const current = profileStore.getProfile("me");
    profileStore.saveProfile({ ...current, trustedBrands: ["已手动新增品牌"] });

    const { ctx } = createMockCtx(async () => ({
      answers: [{ id: QUESTION_ID, selected: [APPROVE_OPTION_LABEL] }],
    }));

    const tool = createReviewProposalTool(ctx, { dataDir });
    const result = (await tool.execute({ proposalId: proposal.id }, createMockExec())) as Record<
      string,
      unknown
    >;

    expect(result.status).toBe("STALE_BASE_HASH");
    expect(result.proposalStatus).toBe("pending");
    expect(result.expectedHash).toBe(proposal.baseHash);
    expect(typeof result.actualHash).toBe("string");
    expect(result.actualHash).not.toBe(proposal.baseHash);
    expect(Array.isArray(result.reDiff)).toBe(true);
    expect((result.reDiff as unknown[]).length).toBeGreaterThan(0);

    const ledger = new ShoppingLedger(path.join(dataDir, "ledger.db"));
    try {
      expect(ledger.getProposal(proposal.id)?.status).toBe("pending");
    } finally {
      ledger.close();
    }
  });

  it.each(["NO_PROVIDER", "DELEGATED_CALLER", "ASK_ABORTED"] as const)(
    "fails closed and leaves proposal pending on userQuestions error %s",
    async (errorCode) => {
      const dataDir = createTempDataDir();
      const { proposal, profileStore } = seedPendingProposal(dataDir, {
        principle: `原则_${errorCode}`,
      });

      const { ctx } = createMockCtx(async () => {
        const err = new Error(`Simulated ${errorCode}`) as Error & { code: string };
        err.code = errorCode;
        throw err;
      });

      const tool = createReviewProposalTool(ctx, { dataDir });
      const result = (await tool.execute({ proposalId: proposal.id }, createMockExec())) as Record<
        string,
        unknown
      >;

      expect(result.status).toBe(errorCode);
      expect(result.proposalStatus).toBe("pending");
      expect(profileStore.getProfile("me").principles ?? []).not.toContain(`原则_${errorCode}`);

      const ledger = new ShoppingLedger(path.join(dataDir, "ledger.db"));
      try {
        expect(ledger.getProposal(proposal.id)?.status).toBe("pending");
      } finally {
        ledger.close();
      }
    },
  );

  it("fails closed when exec.agent is missing without calling userQuestions.ask", async () => {
    const dataDir = createTempDataDir();
    const { proposal } = seedPendingProposal(dataDir);
    const { ctx, askSpy } = createMockCtx(async () => ({
      answers: [{ id: QUESTION_ID, selected: [APPROVE_OPTION_LABEL] }],
    }));

    const tool = createReviewProposalTool(ctx, { dataDir });
    const result = (await tool.execute(
      { proposalId: proposal.id },
      createMockExec({ agent: undefined }),
    )) as Record<string, unknown>;

    expect(result.status).toBe("MISSING_AGENT_CONTEXT");
    expect(askSpy).not.toHaveBeenCalled();
  });

  it("returns NO_PENDING_PROPOSALS when queue is empty and selects newest proposal when proposalId is omitted", async () => {
    const dataDir = createTempDataDir();
    const { ctx, askSpy } = createMockCtx(async () => ({
      answers: [{ id: QUESTION_ID, selected: [REJECT_OPTION_LABEL] }],
    }));

    const tool = createReviewProposalTool(ctx, { dataDir });
    const emptyRes = (await tool.execute({}, createMockExec())) as Record<string, unknown>;
    expect(emptyRes.status).toBe("NO_PENDING_PROPOSALS");
    expect(askSpy).not.toHaveBeenCalled();

    // Seed two proposals (different members) and filter by memberId
    seedPendingProposal(dataDir, { memberId: "me", brand: "BrandMe" });
    const { proposal: momProposal } = seedPendingProposal(dataDir, {
      memberId: "mom",
      brand: "BrandMom",
    });

    const filteredRes = (await tool.execute({ memberId: "mom" }, createMockExec())) as Record<
      string,
      unknown
    >;
    expect(filteredRes.status).toBe("REJECTED");
    expect(filteredRes.proposalId).toBe(momProposal.id);
    expect(filteredRes.memberId).toBe("mom");
  });
});

describe("curato-skill bundled provider contract", () => {
  it("lists and loads the DSH-adapted shopping-pilot skill at BUNDLED_SKILL_RANK (600)", async () => {
    const provider = createShoppingPilotSkillProvider();
    expect(provider.name).toBe(SHOPPING_PILOT_PROVIDER_NAME);

    const listed = await provider.list({});
    expect(Array.isArray(listed)).toBe(true);
    const candidates = listed as readonly {
      name: string;
      rank: number;
      source: string;
      invocation: { modelInvocable: boolean; userInvocable: boolean };
      resourceBase?: { kind: string; path?: string };
    }[];
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.name).toBe(SHOPPING_PILOT_SKILL_NAME);
    expect(candidates[0]!.rank).toBe(BUNDLED_SKILL_RANK);
    expect(BUNDLED_SKILL_RANK).toBe(600);
    expect(candidates[0]!.source).toBe("bundled");
    expect(candidates[0]!.invocation).toEqual({
      modelInvocable: true,
      userInvocable: true,
    });
    expect(candidates[0]!.resourceBase?.kind).toBe("directory");

    const def = await provider.get(candidates[0] as never, {});
    expect(def).toBeDefined();
    expect(def!.content).toContain("mcp__curato__shopping_profile");
    expect(def!.content).toContain("curato_review_proposal");
    expect(def!.content).not.toContain("app_resolve_proposal");

    const missing = await provider.get({ ...candidates[0]!, name: "other-skill" } as never, {});
    expect(missing).toBeUndefined();
  });

  it("registers provider via ctx.skills.registerProvider in apply()", () => {
    const registerProvider = vi.fn(() => () => {});
    const ctx = { skills: { registerProvider } } as unknown as Context;
    applySkill(ctx);
    expect(registerProvider).toHaveBeenCalledTimes(1);
  });
});

describe("paths.ts resolver and manifest/patch validation", () => {
  it("resolves defaults, env overrides, and throws actionable error when mcp-server is missing", () => {
    const defaultPaths = resolveBuyLensPaths({ packageDir: PACKAGE_DIR, env: {} });
    expect(defaultPaths.repoDir).toBe(path.resolve(PACKAGE_DIR, "../.."));
    expect(defaultPaths.dataDir).toBe(path.join(defaultPaths.repoDir, "data"));
    expect(defaultPaths.mcpServerEntry).toBe(
      path.join(defaultPaths.repoDir, "packages", "mcp-server", "dist", "index.js"),
    );

    const customPaths = resolveBuyLensPaths({
      packageDir: PACKAGE_DIR,
      env: {
        BUYLENS_REPO_DIR: "C:/custom/repo",
        BUYLENS_DATA_DIR: "C:/custom/data",
        BUYLENS_CDP_URL: "http://127.0.0.1:9444",
      },
    });
    expect(customPaths.repoDir).toBe(path.resolve("C:/custom/repo"));
    expect(customPaths.dataDir).toBe(path.resolve("C:/custom/data"));
    expect(customPaths.cdpUrl).toBe("http://127.0.0.1:9444");

    expect(() => assertMcpServerBuilt(path.join(PACKAGE_DIR, "nonexistent-mcp.js"))).toThrow(
      /CURATO_MCP_SERVER_NOT_FOUND/,
    );
  });

  it("validates package.json manifest, locales, icon size, docs, and cordis.patch.yml", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_DIR, "package.json"), "utf8")) as {
      name: string;
      type: string;
      icon: string;
      engines: { node: string; dsh: string };
      dsh: { manifestVersion: number; bundle: { patch: string } };
      exports: Record<string, string>;
      dependencies?: Record<string, string>;
    };

    expect(pkg.name).toBe("@curato/dsh-bundle");
    expect(pkg.type).toBe("module");
    expect(pkg.engines.dsh).toBe("^0.3.0-rc.3");
    expect(pkg.dsh).toEqual({
      manifestVersion: 1,
      bundle: { patch: "./cordis.patch.yml" },
    });
    // Zero runtime dependencies so profile pnpm install never fails on workspace:*
    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.exports["."]).toBe("./lib/index.js");
    expect(pkg.exports["./skill"]).toBe("./lib/skill.js");
    expect(pkg.exports["./cordis.patch.yml"]).toBe("./cordis.patch.yml");
    expect(pkg.exports["./locale/*.json"]).toBe("./locale/*.json");
    expect(pkg.exports["./icon"]).toBe("./icon.svg");
    expect(pkg.exports["./package.json"]).toBe("./package.json");

    // Icon <= 256 KiB
    const iconStat = fs.statSync(path.join(PACKAGE_DIR, pkg.icon));
    expect(iconStat.size).toBeGreaterThan(0);
    expect(iconStat.size).toBeLessThanOrEqual(256 * 1024);

    // Locales & clean Markdown detail doc (no raw HTML tags)
    for (const localeFile of ["locale/zh.json", "locale/en.json"]) {
      const locale = JSON.parse(fs.readFileSync(path.join(PACKAGE_DIR, localeFile), "utf8")) as {
        meta: { title: string; description: string; detail: string };
      };
      expect(locale.meta.title.length).toBeGreaterThan(0);
      expect(locale.meta.description.length).toBeGreaterThan(0);
      expect(locale.meta.detail).toBe("docs/DETAIL.md");
    }

    const detailDoc = fs.readFileSync(path.join(PACKAGE_DIR, "docs/DETAIL.md"), "utf8");
    expect(detailDoc).not.toMatch(/<\/?(div|span|script|style|iframe|table|img)\b/i);

    // cordis.patch.yml structure with !!js tag
    const jsTag = {
      tag: "tag:yaml.org,2002:js",
      resolve(str: string) {
        return { __js: str };
      },
    };
    const patchContent = fs.readFileSync(path.join(PACKAGE_DIR, "cordis.patch.yml"), "utf8");
    const parsed = YAML.parse(patchContent, { customTags: [jsTag] }) as Array<{
      insert?: Array<{ id: string; name: string; config?: Record<string, unknown> }>;
    }>;

    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(1);
    const rows = parsed[0]!.insert ?? [];
    expect(rows.map((r) => r.id)).toEqual(["curato-mcp", "curato-skill", "curato-host"]);

    const mcpRow = rows[0]!;
    expect(mcpRow.name).toBe("@deepseek-ai/dsh-mcp-manager/server");
    expect(mcpRow.config?.serverName).toBe("curato");
    expect(mcpRow.config?.transport).toBe("stdio");
    expect("enabled" in (mcpRow.config ?? {})).toBe(false);
    const mcpEnv = mcpRow.config?.env as Record<string, unknown>;
    expect(mcpEnv.CURATO_DISABLE_APP_TOOLS).toBe("1");

    expect(rows[1]!.name).toBe("@curato/dsh-bundle/skill");
    expect(rows[2]!.name).toBe("@curato/dsh-bundle");
  });

  it("loads built lib/index.js and lib/skill.js cleanly in strict Node ESM without side-effect user-questions import", () => {
    const builtIndexPath = path.join(PACKAGE_DIR, "lib", "index.js");
    const builtSkillPath = path.join(PACKAGE_DIR, "lib", "skill.js");
    expect(fs.existsSync(builtIndexPath)).toBe(true);
    expect(fs.existsSync(builtSkillPath)).toBe(true);

    const builtIndexSrc = fs.readFileSync(builtIndexPath, "utf8");
    // No spurious runtime side-effect import of @deepseek-ai/dsh-user-questions
    expect(builtIndexSrc).not.toMatch(/^import\s+["']@deepseek-ai\/dsh-user-questions["'];/m);
    // ESM createRequire shim is present for CJS deps (e.g. yaml) bundled into ESM
    expect(builtIndexSrc).toContain("createRequire");

    // Execute strict Node ESM import AND run createReviewProposalTool against real temp dataDir
    // in a fresh child process (where global `require` is undefined), exercising bundled yaml + node:sqlite
    const tempDir = createTempDataDir();
    const { proposal } = seedPendingProposal(tempDir, {
      principle: "严格ESM运行校验",
    });
    const indexUrl = pathToFileURL(builtIndexPath).href;
    const skillUrl = pathToFileURL(builtSkillPath).href;
    const out = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        [
          `const [h, s] = await Promise.all([import(${JSON.stringify(indexUrl)}), import(${JSON.stringify(skillUrl)})]);`,
          `const tool = h.createReviewProposalTool({ tools: { register() { return () => {}; } }, userQuestions: { async ask() { return { answers: [{ id: h.QUESTION_ID, selected: [h.APPROVE_OPTION_LABEL] }] }; } } }, { dataDir: ${JSON.stringify(tempDir)} });`,
          `const res = await tool.execute({ proposalId: ${JSON.stringify(proposal.id)} }, { agent: { id: "root" }, signal: new AbortController().signal });`,
          `console.log(JSON.stringify({ host: { name: h.name, inject: h.inject, hasApply: typeof h.apply === "function", hasConfig: Boolean(h.Config) }, skill: { name: s.name, inject: s.inject, hasApply: typeof s.apply === "function" }, approveStatus: res.status }));`,
        ].join(" "),
      ],
      { cwd: PACKAGE_DIR, encoding: "utf8" },
    );

    const loaded = JSON.parse(out.trim()) as {
      host: { name: string; inject: string[]; hasApply: boolean; hasConfig: boolean };
      skill: { name: string; inject: string[]; hasApply: boolean };
      approveStatus: string;
    };
    expect(loaded.host).toEqual({
      name: "curato-host",
      inject: ["tools", "userQuestions"],
      hasApply: true,
      hasConfig: true,
    });
    expect(loaded.skill).toEqual({
      name: "curato-skill",
      inject: ["skills"],
      hasApply: true,
    });
    expect(loaded.approveStatus).toBe("ACCEPTED");
  });
});

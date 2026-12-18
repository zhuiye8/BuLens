import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type InferValue, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import type {} from "@deepseek-ai/dsh-user-questions";
import z from "@deepseek-ai/schemastery";
import {
  ProfileStore,
  ShoppingLedger,
  StaleProposalError,
  type ProfileProposal,
} from "@buylens/core";
import { resolveBuyLensPaths } from "./paths.js";
import {
  APPROVE_OPTION_LABEL,
  QUESTION_ID,
  REJECT_OPTION_LABEL,
  formatProposalDiffMarkdown,
  parseApprovalAnswer,
} from "./proposal-review.js";

export const name = "curato-host";
export const inject = ["tools", "userQuestions"];

export interface Config {
  dataDir?: string;
  repoDir?: string;
}

export const Config: z<Config> = z.object({
  dataDir: z
    .string()
    .description("Override BuyLens data/ directory containing ledger.db and profiles/."),
  repoDir: z
    .string()
    .description("Override BuyLens repository root directory."),
});

const REVIEW_PROPOSAL_PARAMETERS = {
  proposalId: {
    type: "string",
    description:
      "Optional pending L1 proposal ID to review. If omitted, reviews the newest pending proposal.",
  },
  memberId: {
    type: "string",
    description:
      "Optional member profile ID filter (for example 'me') when selecting a pending proposal.",
  },
} as const;

const REVIEW_PROPOSAL_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: true,
  properties: {
    status: {
      type: "string",
      required: true,
      description:
        "Outcome status: ACCEPTED, REJECTED, NO_PENDING_PROPOSALS, PROPOSAL_NOT_FOUND, PROPOSAL_ALREADY_RESOLVED, PROPOSAL_MEMBER_MISMATCH, STALE_BASE_HASH, PENDING_USER_FEEDBACK, PENDING_NO_DECISION, MISSING_AGENT_CONTEXT, NO_PROVIDER, DELEGATED_CALLER, CALLER_NOT_LIVE, ASK_ABORTED, ASK_CANCELLED, or ASK_FAILED.",
    },
    message: {
      type: "string",
      required: true,
      description: "Human- and model-readable outcome explanation.",
    },
  },
} as const;

type ReviewProposalOutput = InferValue<typeof REVIEW_PROPOSAL_OUTPUT_SCHEMA>;

function toReviewOutput(
  payload: Record<string, unknown> & { status: string; message: string },
): ReviewProposalOutput {
  return JSON.parse(JSON.stringify(payload)) as ReviewProposalOutput;
}

function extractErrorCode(err: unknown): string {
  if (err && typeof err === "object") {
    const maybeCode = (err as { code?: unknown }).code;
    if (typeof maybeCode === "string" && maybeCode.trim().length > 0) {
      return maybeCode.trim();
    }
    const maybeName = (err as { name?: unknown }).name;
    if (maybeName === "AbortError") {
      return "ASK_ABORTED";
    }
  }
  return "ASK_FAILED";
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return String(err);
}

function isStaleProposalError(err: unknown): err is StaleProposalError {
  return (
    err instanceof StaleProposalError ||
    (Boolean(err) &&
      typeof err === "object" &&
      (err as { code?: unknown }).code === "STALE_BASE_HASH")
  );
}

export function createReviewProposalTool(ctx: Context, config: Config = {}): ToolDefinition {
  return defineTool({
    name: "curato_review_proposal",
    description:
      "Present a pending Curato L1 long-term profile proposal to the user via a blocking native DSH Markdown diff card so the human can explicitly approve or reject writing to data/profiles/*.yaml. Never accepts a model-supplied decision; fails closed if no live interactive human approves.",
    host: "independent",
    parameters: REVIEW_PROPOSAL_PARAMETERS,
    output: {
      schema: REVIEW_PROPOSAL_OUTPUT_SCHEMA,
      render(_args, value) {
        return [{ type: "text", text: JSON.stringify(value, null, 2) }];
      },
    },
    async execute(args, exec): Promise<ReviewProposalOutput> {
      if (!exec.agent) {
        return toReviewOutput({
          status: "MISSING_AGENT_CONTEXT",
          proposalStatus: "pending",
          message:
            "Fail-closed: curato_review_proposal requires a live root agent context to ask the human.",
        });
      }

      const paths = resolveBuyLensPaths({
        dataDir: config.dataDir,
        repoDir: config.repoDir,
      });

      let targetProposal: ProfileProposal | null = null;
      let pendingCount = 0;

      // Phase 1: Lazily read target pending proposal and close SQLite before waiting on human input.
      const readLedger = new ShoppingLedger(paths.ledgerDbPath);
      try {
        if (args.proposalId) {
          const found = readLedger.getProposal(args.proposalId);
          if (!found) {
            return toReviewOutput({
              status: "PROPOSAL_NOT_FOUND",
              proposalId: args.proposalId,
              message: `Proposal "${args.proposalId}" does not exist in ${paths.ledgerDbPath}.`,
            });
          }
          if (found.status !== "pending") {
            return toReviewOutput({
              status: "PROPOSAL_ALREADY_RESOLVED",
              proposalId: found.id,
              memberId: found.memberId,
              proposalStatus: found.status,
              message: `Proposal "${found.id}" is already "${found.status}".`,
            });
          }
          if (args.memberId && found.memberId !== args.memberId) {
            return toReviewOutput({
              status: "PROPOSAL_MEMBER_MISMATCH",
              proposalId: found.id,
              expectedMemberId: args.memberId,
              actualMemberId: found.memberId,
              proposalStatus: "pending",
              message: `Proposal "${found.id}" belongs to member "${found.memberId}", not "${args.memberId}".`,
            });
          }
          targetProposal = found;
          pendingCount = readLedger.listPendingProposals(found.memberId).length;
        } else {
          const pending = readLedger.listPendingProposals(args.memberId);
          if (pending.length === 0) {
            return toReviewOutput({
              status: "NO_PENDING_PROPOSALS",
              memberId: args.memberId ?? null,
              message: args.memberId
                ? `No pending L1 profile proposals found for member "${args.memberId}".`
                : "No pending L1 profile proposals found.",
            });
          }
          targetProposal = pending[0]!;
          pendingCount = pending.length;
        }
      } finally {
        readLedger.close();
      }

      const markdownDiff = formatProposalDiffMarkdown(targetProposal);

      // Phase 2: Blocking native DSH question card (NO wait, NO timeoutMs — stays out of continued projection).
      let answer;
      try {
        answer = await ctx.userQuestions.ask({
          agent: exec.agent,
          signal: exec.signal,
          questions: [
            {
              id: QUESTION_ID,
              header: "拾度 · L1 长期档案审批",
              question: `是否将提案 ${targetProposal.id} 写入成员「${targetProposal.memberId}」的长期档案？`,
              detail: markdownDiff,
              options: [
                {
                  label: APPROVE_OPTION_LABEL,
                  description: "校验 baseHash 后写入 data/profiles/*.yaml",
                },
                {
                  label: REJECT_OPTION_LABEL,
                  description: "标记为 rejected，保持 YAML 档案不变",
                },
              ],
            },
          ],
        });
      } catch (err) {
        const code = extractErrorCode(err);
        return toReviewOutput({
          status: code,
          proposalId: targetProposal.id,
          memberId: targetProposal.memberId,
          proposalStatus: "pending",
          message: `Approval did not complete (${code}); proposal "${targetProposal.id}" remains pending. ${extractErrorMessage(err)}`,
        });
      }

      const parsed = parseApprovalAnswer(answer);
      if (parsed.decision === "pending") {
        if (parsed.reason === "CUSTOM_FEEDBACK") {
          return toReviewOutput({
            status: "PENDING_USER_FEEDBACK",
            reason: parsed.reason,
            proposalId: targetProposal.id,
            memberId: targetProposal.memberId,
            proposalStatus: "pending",
            customFeedback: parsed.custom ?? "",
            message: `User provided custom feedback instead of approving; proposal "${targetProposal.id}" remains pending.`,
          });
        }
        return toReviewOutput({
          status: "PENDING_NO_DECISION",
          reason: parsed.reason,
          proposalId: targetProposal.id,
          memberId: targetProposal.memberId,
          proposalStatus: "pending",
          message: `No explicit approve/reject choice was made (${parsed.reason}); proposal "${targetProposal.id}" remains pending.`,
        });
      }

      // Phase 3: Lazily re-open SQLite + ProfileStore and commit the human decision atomically.
      const writeLedger = new ShoppingLedger(paths.ledgerDbPath);
      const profileStore = new ProfileStore(paths.dataDir);
      try {
        const resolved = writeLedger.resolveProposal(
          targetProposal.id,
          parsed.decision,
          profileStore,
        );

        if (parsed.decision === "accept") {
          const appliedDiff = resolved.diff ?? targetProposal.diff;
          return toReviewOutput({
            status: "ACCEPTED",
            proposalId: targetProposal.id,
            memberId: targetProposal.memberId,
            proposalStatus: "accepted",
            remainingPendingCount: Math.max(0, pendingCount - 1),
            appliedDiffCount: appliedDiff.length,
            diff: appliedDiff,
            message: `Proposal "${targetProposal.id}" approved by user and written to member "${targetProposal.memberId}" L1 profile YAML.`,
          });
        }

        return toReviewOutput({
          status: "REJECTED",
          proposalId: targetProposal.id,
          memberId: targetProposal.memberId,
          proposalStatus: "rejected",
          remainingPendingCount: Math.max(0, pendingCount - 1),
          message: `Proposal "${targetProposal.id}" rejected by user; member "${targetProposal.memberId}" L1 profile YAML was not modified.`,
        });
      } catch (err) {
        if (isStaleProposalError(err)) {
          return toReviewOutput({
            status: "STALE_BASE_HASH",
            proposalId: err.proposalId,
            memberId: err.memberId,
            proposalStatus: "pending",
            expectedHash: err.expectedHash,
            actualHash: err.actualHash,
            reDiff: err.reDiff,
            message: err.message,
          });
        }

        const msg = extractErrorMessage(err);
        if (msg.startsWith("PROPOSAL_ALREADY_RESOLVED:")) {
          return toReviewOutput({
            status: "PROPOSAL_ALREADY_RESOLVED",
            proposalId: targetProposal.id,
            memberId: targetProposal.memberId,
            message: msg,
          });
        }
        if (msg.startsWith("PROPOSAL_NOT_FOUND:")) {
          return toReviewOutput({
            status: "PROPOSAL_NOT_FOUND",
            proposalId: targetProposal.id,
            memberId: targetProposal.memberId,
            message: msg,
          });
        }
        throw err;
      } finally {
        writeLedger.close();
      }
    },
  });
}

export function apply(ctx: Context, config: Config = {}): void {
  const tool = createReviewProposalTool(ctx, config);
  ctx.tools.register(tool);
}

export {
  APPROVE_OPTION_LABEL,
  QUESTION_ID,
  REJECT_OPTION_LABEL,
  formatDiffValueForMarkdown,
  formatProposalDiffMarkdown,
  parseApprovalAnswer,
  type ApprovalAnswerItemLike,
  type ApprovalAnswerLike,
  type ParsedApprovalDecision,
} from "./proposal-review.js";
export {
  assertMcpServerBuilt,
  getDefaultPackageDir,
  resolveBuyLensPaths,
  type BuyLensPaths,
  type ResolveBuyLensPathsOptions,
} from "./paths.js";

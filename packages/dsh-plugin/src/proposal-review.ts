import type { ProfileDiffEntry, ProfileProposal } from "@buylens/core";

export const QUESTION_ID = "curato_l1_decision" as const;
export const APPROVE_OPTION_LABEL = "确认写入" as const;
export const REJECT_OPTION_LABEL = "拒绝提案" as const;

export interface ApprovalAnswerItemLike {
  readonly id: string;
  readonly selected: readonly string[];
  readonly custom?: string;
}

export interface ApprovalAnswerLike {
  readonly answers: readonly ApprovalAnswerItemLike[];
}

export type ParsedApprovalDecision =
  | { readonly decision: "accept" }
  | { readonly decision: "reject" }
  | {
      readonly decision: "pending";
      readonly reason:
        | "MISSING_ANSWER"
        | "USER_SKIPPED"
        | "CUSTOM_FEEDBACK"
        | "UNRECOGNIZED_SELECTION";
      readonly custom?: string;
      readonly selected?: readonly string[];
    };

const MAX_CELL_CHARS = 180;

/**
 * Escapes arbitrary values for safe single-line GitHub-Flavored Markdown table cells.
 */
export function formatDiffValueForMarkdown(value: unknown): string {
  if (value === undefined) {
    return "—";
  }
  let raw: string;
  if (typeof value === "string") {
    raw = value;
  } else {
    try {
      raw = JSON.stringify(value);
    } catch {
      raw = String(value);
    }
  }

  const singleLine = raw.replace(/\r\n|\r|\n/g, " ↵ ");
  const truncated =
    singleLine.length > MAX_CELL_CHARS
      ? `${singleLine.slice(0, MAX_CELL_CHARS - 1)}…`
      : singleLine;

  return truncated.replace(/\\/g, "\\\\").replace(/\|/g, "\\|");
}

function escapeInlineCode(value: string): string {
  return value.replace(/`/g, "\\`").replace(/\r\n|\r|\n/g, " ");
}

function formatOpLabel(op: ProfileDiffEntry["op"]): string {
  switch (op) {
    case "add":
      return "新增 (`add`)";
    case "update":
      return "更新 (`update`)";
    case "unset":
      return "移除 (`unset`)";
  }
}

/**
 * Renders a human-readable Markdown diff card for a pending L1 profile proposal.
 */
export function formatProposalDiffMarkdown(proposal: ProfileProposal): string {
  const sourceLabel =
    proposal.source === "mission"
      ? proposal.missionId
        ? `任务复盘沉淀 (\`mission\`, \`${escapeInlineCode(proposal.missionId)}\`)`
        : "任务复盘沉淀 (`mission`)"
      : "对话偏好提取 (`chat`)";

  const lines: string[] = [
    "### L1 长期档案变更提案",
    "",
    `- **提案 ID**：\`${escapeInlineCode(proposal.id)}\``,
    `- **目标成员**：\`${escapeInlineCode(proposal.memberId)}\``,
    `- **变更来源**：${sourceLabel}`,
    `- **基准哈希 (\`baseHash\`)**：\`${escapeInlineCode(proposal.baseHash)}\``,
    `- **创建时间**：\`${escapeInlineCode(proposal.createdAt)}\``,
    "",
  ];

  if (proposal.diff.length === 0) {
    lines.push("> 本提案未包含字段级变更明细。");
  } else {
    lines.push("| 字段路径 | 操作 | 变更前 | 变更后 |");
    lines.push("| :--- | :--- | :--- | :--- |");
    for (const entry of proposal.diff) {
      const fieldPath = `\`${escapeInlineCode(entry.path).replace(/\|/g, "\\|")}\``;
      const opLabel = formatOpLabel(entry.op);
      const before = formatDiffValueForMarkdown(entry.before);
      const after = formatDiffValueForMarkdown(entry.after);
      lines.push(`| ${fieldPath} | ${opLabel} | ${before} | ${after} |`);
    }
  }

  lines.push("");
  lines.push(
    "> 仅当您明确选择 **确认写入** 时，系统才会校验 `baseHash` 并写入 `data/profiles/*.yaml`；跳过、取消或输入自定义补充说明将保留提案为 `pending`。",
  );

  return lines.join("\n");
}

/**
 * Strict fail-closed decision parser for DSH `ctx.userQuestions.ask` answers.
 *
 * - Returns `"accept"` ONLY when `selected.length === 1 && selected[0] === "确认写入" && !custom`.
 * - Returns `"reject"` ONLY when `selected.length === 1 && selected[0] === "拒绝提案" && !custom`.
 * - Returns `"pending"` with an explicit reason for skipped answers, custom text, multiple selections, or unknown labels.
 */
export function parseApprovalAnswer(
  answer: ApprovalAnswerLike | null | undefined,
  questionId: string = QUESTION_ID,
): ParsedApprovalDecision {
  const item = answer?.answers?.find((entry) => entry.id === questionId);
  if (!item) {
    return { decision: "pending", reason: "MISSING_ANSWER" };
  }

  const custom = item.custom?.trim();
  if (custom) {
    return {
      decision: "pending",
      reason: "CUSTOM_FEEDBACK",
      custom,
      selected: [...item.selected],
    };
  }

  if (item.selected.length === 0) {
    return { decision: "pending", reason: "USER_SKIPPED" };
  }

  if (item.selected.length === 1 && item.selected[0] === APPROVE_OPTION_LABEL) {
    return { decision: "accept" };
  }

  if (item.selected.length === 1 && item.selected[0] === REJECT_OPTION_LABEL) {
    return { decision: "reject" };
  }

  return {
    decision: "pending",
    reason: "UNRECOGNIZED_SELECTION",
    selected: [...item.selected],
  };
}

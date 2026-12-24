import { prisma, decryptAes128Gcm, sha256Hex } from "@xingmai/database";
import { GuardrailError } from "../guardrails/index.js";

/**
 * 异步客户回执回调（最多 5 次指数退避重试）
 */
export async function deliverWebhookWithBackoff(
  callbackUrl: string,
  payload: unknown,
  opts?: { maxRetries?: number; baseDelayMs?: number; fetchFn?: typeof fetch }
): Promise<{ delivered: boolean; attempts: number; lastStatus?: number }> {
  const maxRetries = opts?.maxRetries ?? 5;
  const baseDelayMs = opts?.baseDelayMs ?? 100;
  const fetchFn = opts?.fetchFn ?? fetch;
  let lastStatus: number | undefined;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetchFn(callbackUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Xingmai-Attempt": String(attempt) },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5000),
      });
      lastStatus = res.status;
      if (res.ok) {
        return { delivered: true, attempts: attempt, lastStatus };
      }
    } catch {
      // retry
    }
    if (attempt < maxRetries) {
      await new Promise((r) => setTimeout(r, baseDelayMs * Math.pow(2, attempt - 1)));
    }
  }
  return { delivered: false, attempts: maxRetries, lastStatus };
}

function csvEscape(value: unknown): string {
  const str = String(value ?? "");
  if (str.includes(",") || str.includes('"') || str.includes("\n")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * 生成融合报表异步 CSV 内容与 SHA-256 摘要（默认脱敏；明文强制要求双人审批 approverId）
 */
export async function buildExportCsvForTask(taskId: string): Promise<{
  csvContent: string;
  fileSha256: string;
  rowCount: number;
}> {
  const task = await prisma.exportTask.findUnique({ where: { id: taskId } });
  if (!task) {
    throw new GuardrailError("EXPORT", "TASK_NOT_FOUND", "导出任务不存在", 404);
  }
  if (task.includePlain && !task.approverId) {
    throw new GuardrailError(
      "EXPORT_DUAL_APPROVAL",
      "PLAIN_EXPORT_APPROVAL_REQUIRED",
      "明文手机号导出必须先经安全保密员/复核人双人审批",
      403
    );
  }

  const filter = (task.filterJson ?? {}) as { issueId?: string };
  const rows = await prisma.msgParentTask.findMany({
    where: {
      tenantId: task.tenantId,
      ...(filter.issueId ? { issueId: filter.issueId } : {}),
    },
    orderBy: { submitTime: "desc" },
    take: 50000,
  });

  const headers = [
    "母单ID",
    "期次ID",
    "号码",
    "运营商",
    "终端厂商",
    "回落模式",
    "最终渠道",
    "终态",
    "是否回落",
    "剔除原因",
    "计费条数",
    "阅信解析",
    "曝光PV",
    "点击PV",
    "提交时间",
    "送达时间",
  ];

  const lines = [headers.join(",")];
  for (const r of rows) {
    const mobileDisplay = task.includePlain ? decryptAes128Gcm(r.mobileEnc) : r.mobileMask;
    lines.push(
      [
        r.parentMsgId,
        r.issueId,
        mobileDisplay,
        r.carrier,
        r.vendorBrand ?? "",
        r.fallbackMode,
        r.finalChannel ?? "",
        r.finalStatus,
        r.isFallback ? "是" : "否",
        r.excludeReason ?? "",
        r.billCount,
        r.aimParsed ? "已解析" : "未解析",
        r.exposedPv,
        r.clickedPv,
        r.submitTime.toISOString(),
        r.deliverTime ? r.deliverTime.toISOString() : "",
      ]
        .map(csvEscape)
        .join(",")
    );
  }

  const csvContent = "\uFEFF" + lines.join("\n");
  const fileSha256 = sha256Hex(csvContent);
  return { csvContent, fileSha256, rowCount: rows.length };
}

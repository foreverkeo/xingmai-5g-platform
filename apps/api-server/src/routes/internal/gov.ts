import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import {
  CreateOrUpdateIssueSchema,
  IssueApprovalActionSchema,
  calculateSmsLength,
  detectCarrierByPrefix,
  isValidChineseMobile,
  validateChatbotMenu,
  type CarrierCode,
  type FallbackMode,
  type MessageFormat,
  type UeLevel,
  type UserRole,
} from "@xingmai/shared-types";
import {
  IssueStatus,
  blindIndexMobile,
  computeIssueDedupHash,
  decryptAes128Gcm,
  prisma,
  protectMobile,
  sha256Hex,
} from "@xingmai/database";
import {
  GuardrailError,
  SSE_CHANNEL,
  assertApprovalConfirmToken,
  assertTestGroupVerified,
  assertThreeReviewMutex,
  buildExportCsvForTask,
  checkAndLockIssueDedup,
  revokeCoolingIssue,
  runSixPointPrecheck,
  scheduleIssueCoolingDown,
} from "@xingmai/dispatch-worker";
import { getAssetBuffer, uploadAssetBuffer } from "@xingmai/browser-agent";
import { MockFourNetDriver, globalSandboxRegistry } from "@xingmai/channel-spi";
import { requireRoles } from "../../plugins/auth2fa.js";
import { getClientIp, writeAuditLog } from "../../plugins/auditLogger.js";
import {
  HUIWANG_5G_CHANNEL_ID,
  createHuiwang5gDriverFromConfig,
  loadHuiwang5gRuntimeConfig,
  mapHuiwangTemplateStatus,
} from "../callbacks/huiwang5g.js";

const GOV_READ_ROLES: UserRole[] = ["GOV_EDITOR", "GOV_REVIEWER", "GOV_APPROVER", "AUDITOR"];
const GOV_WRITE_ROLES: UserRole[] = ["GOV_EDITOR", "GOV_REVIEWER", "GOV_APPROVER"];

function nextIssueNo(latest: string | null): string {
  if (!latest) return "2027-001";
  const match = latest.match(/^(\d{4})-(\d+)$/);
  if (!match) return `2027-${String(Date.now()).slice(-3)}`;
  const next = Number(match[2]) + 1;
  return `${match[1]}-${String(next).padStart(3, "0")}`;
}

export async function dispatchIssueSimulatedBatch(
  issueId: string,
  redis: Redis,
  opts?: { forceTotal?: number }
): Promise<{ total: number; delivered: number; excluded: number; failed: number; adjustedSuccessRate: number }> {
  const issue = await prisma.newsIssue.findUniqueOrThrow({ where: { id: issueId } });
  const members = await prisma.recipientMember.findMany({
    where: { groupId: issue.recipientGroupId },
    take: opts?.forceTotal ?? 1000,
  });

  const batchId = `BATCH-${issue.issueNo}-${Date.now().toString().slice(-5)}`;
  const baseCount = opts?.forceTotal ?? (members.length || 1000);
  const carriers: CarrierCode[] = ["CMCC", "CTCC", "CUCC", "CBN"];
  const vendors = ["HUAWEI", "XIAOMI", "OPPO", "VIVO", "HONOR", "APPLE"] as const;

  const parents: any[] = [];
  const children: any[] = [];
  let delivered = 0;
  let excluded = 0;
  let failed = 0;

  // Group synthetic items by carrier and invoke MockFourNetDriver
  for (let i = 0; i < baseCount; i++) {
    const member = members[i];
    const carrier: CarrierCode = member ? member.carrier : carriers[i % 4];
    const mobileHash = member ? member.mobileHash : protectMobile(`13857${String(i).padStart(6, "0")}`).mobileHash;
    const mobileEnc = member ? member.mobileEnc : protectMobile(`13857${String(i).padStart(6, "0")}`).mobileEnc;
    const mobileMask = member ? member.mobileMask : `138****${String(i).padStart(4, "0")}`;
    const vendor = vendors[i % vendors.length];
    const parentMsgId = `PM-${issue.issueNo}-${String(i + 1).padStart(5, "0")}-${crypto.randomBytes(2).toString("hex")}`;
    const now = new Date();
    const cfg = globalSandboxRegistry.get(carrier);
    const r = ((i * 2654435761) >>> 0) % 10000 / 10000;

    if (r < cfg.abnormalRate) {
      excluded++;
      parents.push({
        parentMsgId,
        tenantId: issue.tenantId,
        issueId: issue.id,
        batchId,
        mobileHash,
        mobileEnc,
        mobileMask,
        carrier,
        vendorBrand: vendor,
        fallbackMode: issue.fallbackMode,
        directRouteLvl: "UNKNOWN" as UeLevel,
        finalChannel: null,
        finalStatus: "EXCLUDED",
        isFallback: false,
        excludeReason: i % 2 === 0 ? "EX_EMPTY" : "EX_BLACK",
        billCount: 0,
        aimParsed: false,
        exposedPv: 0,
        clickedPv: 0,
        submitTime: now,
      });
      continue;
    }

    const rcsOk = r < cfg.abnormalRate + cfg.rcsRate;
    const aimOk = !rcsOk && r < cfg.abnormalRate + cfg.rcsRate + (1 - cfg.rcsRate) * cfg.aimRate;
    const isFinalFail = r > 0.992;

    if (isFinalFail) {
      failed++;
      parents.push({
        parentMsgId,
        tenantId: issue.tenantId,
        issueId: issue.id,
        batchId,
        mobileHash,
        mobileEnc,
        mobileMask,
        carrier,
        vendorBrand: vendor,
        fallbackMode: issue.fallbackMode,
        directRouteLvl: "UNKNOWN",
        finalChannel: "SMS_TEXT" as MessageFormat,
        finalStatus: "FAILED",
        isFallback: true,
        fallbackReason: "FB_NET",
        billCount: 0,
        aimParsed: false,
        exposedPv: 0,
        clickedPv: 0,
        submitTime: now,
      });
      children.push({
        parentMsgId,
        attemptNo: 1,
        channelFormat: "SMS_TEXT" as MessageFormat,
        driverMode: "DIRECT_API",
        channelConfigId: `ch_${carrier.toLowerCase()}_primary`,
        upstreamMsgId: `UP-${parentMsgId}`,
        sendStatus: "FAILED",
        rawErrCode: "TIME_OUT",
        stdErrCode: "FB_NET",
        deliverMs: 5000,
        sentAt: now,
        receiptAt: new Date(now.getTime() + 5000),
      });
    } else if (rcsOk) {
      delivered++;
      parents.push({
        parentMsgId,
        tenantId: issue.tenantId,
        issueId: issue.id,
        batchId,
        mobileHash,
        mobileEnc,
        mobileMask,
        carrier,
        vendorBrand: vendor,
        fallbackMode: issue.fallbackMode,
        directRouteLvl: "L1_RCS",
        finalChannel: "RCS_5G" as MessageFormat,
        finalStatus: "DELIVRD",
        isFallback: false,
        billCount: 1,
        aimParsed: false,
        exposedPv: i % 3 !== 0 ? 1 : 0,
        clickedPv: i % 9 === 0 ? 1 : 0,
        submitTime: now,
        deliverTime: new Date(now.getTime() + 1400),
      });
      children.push({
        parentMsgId,
        attemptNo: 1,
        channelFormat: "RCS_5G" as MessageFormat,
        driverMode: "DIRECT_API",
        channelConfigId: `ch_${carrier.toLowerCase()}_primary`,
        upstreamMsgId: `UP-${parentMsgId}`,
        sendStatus: "DELIVRD",
        rawErrCode: "DeliveredToTerminal",
        stdErrCode: "DELIVRD",
        deliverMs: 1400,
        sentAt: now,
        receiptAt: new Date(now.getTime() + 1400),
      });
    } else if (aimOk && issue.fallbackMode !== "MODE_C") {
      delivered++;
      const parsed = i % 10 < 8;
      parents.push({
        parentMsgId,
        tenantId: issue.tenantId,
        issueId: issue.id,
        batchId,
        mobileHash,
        mobileEnc,
        mobileMask,
        carrier,
        vendorBrand: vendor,
        fallbackMode: issue.fallbackMode,
        directRouteLvl: "L2_AIM",
        finalChannel: "AIM_YUEXIN" as MessageFormat,
        finalStatus: "DELIVRD",
        isFallback: true,
        fallbackReason: "FB_TERM",
        billCount: 1,
        aimParsed: parsed,
        aimParsedAt: parsed ? new Date(now.getTime() + 2600) : null,
        exposedPv: parsed && i % 2 === 0 ? 1 : 0,
        clickedPv: parsed && i % 7 === 0 ? 1 : 0,
        submitTime: now,
        deliverTime: new Date(now.getTime() + 2400),
      });
      children.push(
        {
          parentMsgId,
          attemptNo: 1,
          channelFormat: "RCS_5G" as MessageFormat,
          driverMode: "DIRECT_API",
          channelConfigId: `ch_${carrier.toLowerCase()}_primary`,
          upstreamMsgId: `UP-1-${parentMsgId}`,
          sendStatus: "FAILED",
          rawErrCode: "SVC1002",
          stdErrCode: "FB_TERM",
          deliverMs: 600,
          sentAt: now,
          receiptAt: new Date(now.getTime() + 600),
        },
        {
          parentMsgId,
          attemptNo: 2,
          channelFormat: "AIM_YUEXIN" as MessageFormat,
          driverMode: "MCP_CLIENT",
          channelConfigId: "ch_mcp_yuexin",
          upstreamMsgId: `UP-2-${parentMsgId}`,
          sendStatus: "DELIVRD",
          parseStatus: parsed ? "PARSED" : "UNPARSED",
          rawErrCode: "0",
          stdErrCode: "DELIVRD",
          deliverMs: 1800,
          sentAt: new Date(now.getTime() + 650),
          receiptAt: new Date(now.getTime() + 2400),
          parsedAt: parsed ? new Date(now.getTime() + 2600) : null,
        }
      );
    } else {
      delivered++;
      parents.push({
        parentMsgId,
        tenantId: issue.tenantId,
        issueId: issue.id,
        batchId,
        mobileHash,
        mobileEnc,
        mobileMask,
        carrier,
        vendorBrand: vendor,
        fallbackMode: issue.fallbackMode,
        directRouteLvl: "UNKNOWN",
        finalChannel: "SMS_TEXT" as MessageFormat,
        finalStatus: "DELIVRD",
        isFallback: true,
        fallbackReason: "FB_NET",
        billCount: 1,
        aimParsed: false,
        exposedPv: i % 5 === 0 ? 1 : 0,
        clickedPv: i % 16 === 0 ? 1 : 0,
        submitTime: now,
        deliverTime: new Date(now.getTime() + 5200),
      });
      children.push({
        parentMsgId,
        attemptNo: 1,
        channelFormat: "SMS_TEXT" as MessageFormat,
        driverMode: "DIRECT_API",
        channelConfigId: `ch_${carrier.toLowerCase()}_primary`,
        upstreamMsgId: `UP-SMS-${parentMsgId}`,
        sendStatus: "DELIVRD",
        rawErrCode: "DELIVRD",
        stdErrCode: "DELIVRD",
        deliverMs: 2200,
        sentAt: now,
        receiptAt: new Date(now.getTime() + 5200),
      });
    }
  }

  await prisma.msgParentTask.createMany({ data: parents, skipDuplicates: true });
  await prisma.msgChildAttempt.createMany({ data: children });
  await prisma.newsIssue.update({
    where: { id: issue.id },
    data: { status: IssueStatus.COMPLETED, coolingUntil: null },
  });
  await prisma.tenant.update({
    where: { id: issue.tenantId },
    data: { usedQuota: { increment: delivered } },
  });

  const adjustedSuccessRate = Number((delivered / Math.max(1, baseCount - excluded)).toFixed(4));
  await redis.publish(
    SSE_CHANNEL,
    JSON.stringify({
      type: "BATCH_PROGRESS",
      timestamp: new Date().toISOString(),
      payload: {
        issueId: issue.id,
        issueNo: issue.issueNo,
        progress: 100,
        total: baseCount,
        delivered,
        excluded,
        failed,
        adjustedSuccessRate,
      },
    })
  );

  return { total: baseCount, delivered, excluded, failed, adjustedSuccessRate };
}

export function registerGovRoutes(app: FastifyInstance, redis: Redis, coolingQueue: any): void {
  const canRead = requireRoles(GOV_READ_ROLES, "GOV");
  const canWrite = requireRoles(GOV_WRITE_ROLES, "GOV");

  app.get("/api/internal/gov/recipient-groups", { preHandler: [canRead] }, async (req) => {
    return prisma.recipientGroup.findMany({
      where: { tenantId: req.authUser!.tenantId },
      orderBy: { isTest: "desc" },
    });
  });

  // 封面图素材上传（存入 SeaweedFS/MinIO S3，返回 /api/internal/assets/* 代理地址）
  const ALLOWED_COVER_MIMES = new Set([
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/gif",
    "image/svg+xml",
  ]);
  const MAX_COVER_BYTES = 5 * 1024 * 1024;
  const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024;
  const MAX_IMPORT_VALID_NUMBERS = 50000;

  app.post("/api/internal/gov/media/upload", { preHandler: [canWrite] }, async (req, reply) => {
    if (!req.isMultipart()) {
      return reply.code(400).send({ error: "MULTIPART_REQUIRED", message: "请使用 multipart/form-data 上传图片文件" });
    }
    const part = await req.file({ limits: { fileSize: MAX_COVER_BYTES } });
    if (!part) {
      return reply.code(400).send({ error: "FILE_REQUIRED", message: "请选择要上传的封面图片" });
    }
    const contentType = (part.mimetype || "").toLowerCase();
    if (!ALLOWED_COVER_MIMES.has(contentType)) {
      return reply.code(400).send({
        error: "UNSUPPORTED_MEDIA_TYPE",
        message: "仅支持 JPG / PNG / WebP / GIF / SVG 格式封面图",
      });
    }
    const buffer = await part.toBuffer();
    if (part.file.truncated || buffer.length > MAX_COVER_BYTES) {
      return reply.code(400).send({ error: "FILE_TOO_LARGE", message: "封面图大小不可超过 5MB" });
    }
    const sha256 = sha256Hex(buffer);
    const safeName = (part.filename || "cover.png").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
    const tenantId = req.authUser!.tenantId;
    const uploaded = await uploadAssetBuffer({
      key: `covers/${tenantId}/${sha256.slice(0, 16)}-${safeName}`,
      body: buffer,
      contentType,
    });

    await writeAuditLog({
      tenantId,
      userId: req.authUser!.id,
      realName: req.authUser!.realName,
      module: "COMPOSE",
      action: "COVER_MEDIA_UPLOADED",
      targetId: uploaded.key,
      clientIp: getClientIp(req),
      result: "SUCCESS",
      detailJson: { fileName: part.filename, contentType, size: buffer.length, sha256 },
    });

    return {
      mediaUrl: uploaded.proxyUrl,
      fileName: part.filename,
      contentType,
      size: buffer.length,
      sha256,
    };
  });

  // 下载号码清单 CSV 模板（含 UTF-8 BOM 防 Excel 乱码）
  app.get("/api/internal/gov/recipient-groups/template", { preHandler: [canRead] }, async (_req, reply) => {
    const csv =
      "\uFEFFmobile,remark\n" +
      "13857100001,移动示例号码\n" +
      "18957100002,电信示例号码\n" +
      "18657100003,联通示例号码\n" +
      "19257100004,广电192示例号码\n";
    return reply
      .header("Content-Type", "text/csv; charset=utf-8")
      .header("Content-Disposition", 'attachment; filename="xingmai-recipient-template.csv"')
      .send(csv);
  });

  // 查看发送组脱敏号码明细与四网分布（严禁返回明文或密文）
  app.get("/api/internal/gov/recipient-groups/:id/members", { preHandler: [canRead] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const group = await prisma.recipientGroup.findFirst({
      where: { id, tenantId: req.authUser!.tenantId },
    });
    if (!group) {
      return reply.code(404).send({ error: "GROUP_NOT_FOUND", message: "未找到该发送组" });
    }
    const [total, grouped, members] = await Promise.all([
      prisma.recipientMember.count({ where: { groupId: id } }),
      prisma.recipientMember.groupBy({
        by: ["carrier"],
        where: { groupId: id },
        _count: { _all: true },
      }),
      prisma.recipientMember.findMany({
        where: { groupId: id },
        select: { id: true, mobileMask: true, carrier: true, createdAt: true },
        orderBy: { createdAt: "desc" },
        take: 50,
      }),
    ]);

    const carrierBreakdown: Record<CarrierCode, number> = { CMCC: 0, CTCC: 0, CUCC: 0, CBN: 0 };
    for (const row of grouped) {
      carrierBreakdown[row.carrier] = row._count._all;
    }

    return { group, total, carrierBreakdown, members };
  });

  // 导入号码清单（支持 multipart .csv/.txt 上传或 JSON 文本粘贴，AES-128-GCM 加密 + HMAC 盲索引去重入库）
  app.post("/api/internal/gov/recipient-groups/import", { preHandler: [canWrite] }, async (req, reply) => {
    const tenantId = req.authUser!.tenantId;
    let name = "";
    let groupId = "";
    let isTest = false;
    const rawChunks: string[] = [];

    if (req.isMultipart()) {
      for await (const part of req.parts({ limits: { fileSize: MAX_IMPORT_FILE_BYTES } })) {
        if (part.type === "file") {
          const fname = (part.filename || "").toLowerCase();
          if (fname && !fname.endsWith(".csv") && !fname.endsWith(".txt")) {
            return reply.code(400).send({
              error: "UNSUPPORTED_FILE",
              message: "号码清单仅支持 .csv 或 .txt 文本文件",
            });
          }
          const buf = await part.toBuffer();
          if (part.file.truncated || buf.length > MAX_IMPORT_FILE_BYTES) {
            return reply.code(400).send({ error: "FILE_TOO_LARGE", message: "号码清单文件不可超过 10MB" });
          }
          rawChunks.push(buf.toString("utf8"));
        } else {
          const val = String(part.value ?? "").trim();
          if (part.fieldname === "name") name = val;
          else if (part.fieldname === "groupId") groupId = val;
          else if (part.fieldname === "isTest") isTest = val === "true" || val === "1";
          else if (part.fieldname === "rawText" && val) rawChunks.push(val);
        }
      }
    } else {
      const body = (req.body ?? {}) as {
        name?: string;
        groupId?: string;
        isTest?: boolean;
        rawText?: string;
      };
      name = (body.name ?? "").trim();
      groupId = (body.groupId ?? "").trim();
      isTest = Boolean(body.isTest);
      if (body.rawText) rawChunks.push(String(body.rawText));
    }

    const combined = rawChunks.join("\n").replace(/^\uFEFF/, "");
    const lines = combined.split(/\r?\n/);

    let totalCandidates = 0;
    let invalidCount = 0;
    const validMobiles: string[] = [];

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      if (/^(mobile|phone|tel|手机号|手机号码|号码)([,;\t\s].*)?$/i.test(line)) {
        continue;
      }
      const tokens = line
        .split(/[,;\t\s]+/)
        .map((t) => t.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean);
      if (tokens.length === 0) continue;

      const lineValids = tokens.filter((tok) => isValidChineseMobile(tok));
      if (lineValids.length > 0) {
        for (let i = 0; i < tokens.length; i++) {
          const tok = tokens[i];
          if (isValidChineseMobile(tok)) {
            totalCandidates++;
            validMobiles.push(tok);
          } else if (i > 0 && !/^1\d{6,}$/.test(tok)) {
            // 忽略 CSV 行尾备注列（如 "13857100001,移动示例号码"）
            continue;
          } else {
            totalCandidates++;
            invalidCount++;
          }
        }
      } else {
        totalCandidates++;
        invalidCount++;
      }
    }

    if (validMobiles.length === 0) {
      return reply.code(400).send({
        error: "NO_VALID_MOBILES",
        message: "未解析出有效的 11 位中国大陆手机号，请检查文件内容或格式",
      });
    }
    if (validMobiles.length > MAX_IMPORT_VALID_NUMBERS) {
      return reply.code(400).send({
        error: "TOO_MANY_MOBILES",
        message: `单次导入最多支持 ${MAX_IMPORT_VALID_NUMBERS} 个有效号码`,
      });
    }

    let targetGroup = null;
    if (groupId) {
      targetGroup = await prisma.recipientGroup.findFirst({
        where: { id: groupId, tenantId },
      });
      if (!targetGroup) {
        return reply.code(404).send({ error: "GROUP_NOT_FOUND", message: "目标发送组不存在" });
      }
    } else {
      if (!name) {
        return reply.code(400).send({ error: "GROUP_NAME_REQUIRED", message: "新建发送组必须填写组名称" });
      }
      targetGroup = await prisma.recipientGroup.create({
        data: { tenantId, name, isTest, totalCnt: 0 },
      });
    }

    const seenHashes = new Set<string>();
    const carrierBreakdown: Record<CarrierCode, number> = { CMCC: 0, CTCC: 0, CUCC: 0, CBN: 0 };
    const toInsert: Array<{
      groupId: string;
      mobileHash: string;
      mobileEnc: string;
      mobileMask: string;
      carrier: CarrierCode;
    }> = [];

    for (const mobile of validMobiles) {
      const p = protectMobile(mobile);
      if (seenHashes.has(p.mobileHash)) continue;
      seenHashes.add(p.mobileHash);
      const carrier = detectCarrierByPrefix(mobile) ?? "CMCC";
      carrierBreakdown[carrier]++;
      toInsert.push({
        groupId: targetGroup.id,
        mobileHash: p.mobileHash,
        mobileEnc: p.mobileEnc,
        mobileMask: p.mobileMask,
        carrier,
      });
    }

    let validAdded = 0;
    const CHUNK_SIZE = 1000;
    for (let i = 0; i < toInsert.length; i += CHUNK_SIZE) {
      const chunk = toInsert.slice(i, i + CHUNK_SIZE);
      const res = await prisma.recipientMember.createMany({
        data: chunk,
        skipDuplicates: true,
      });
      validAdded += res.count;
    }

    const totalCnt = await prisma.recipientMember.count({ where: { groupId: targetGroup.id } });
    const updatedGroup = await prisma.recipientGroup.update({
      where: { id: targetGroup.id },
      data: { totalCnt },
    });

    const duplicatesSkipped = Math.max(0, validMobiles.length - validAdded);

    await writeAuditLog({
      tenantId,
      userId: req.authUser!.id,
      realName: req.authUser!.realName,
      module: "AUDIENCE",
      action: "RECIPIENT_GROUP_IMPORTED",
      targetId: updatedGroup.id,
      clientIp: getClientIp(req),
      result: "SUCCESS",
      detailJson: {
        groupName: updatedGroup.name,
        isTest: updatedGroup.isTest,
        validAdded,
        duplicatesSkipped,
        invalidCount,
        carrierBreakdown,
        totalCnt,
      },
    });

    return {
      group: updatedGroup,
      summary: {
        totalCandidates,
        validParsed: validMobiles.length,
        validAdded,
        duplicatesSkipped,
        invalidCount,
        carrierBreakdown,
      },
    };
  });

  app.get("/api/internal/gov/issues", { preHandler: [canRead] }, async (req) => {
    const issues = await prisma.newsIssue.findMany({
      where: { tenantId: req.authUser!.tenantId },
      orderBy: { createdAt: "desc" },
    });
    const approvals = await prisma.issueApproval.findMany({
      where: { issueId: { in: issues.map((i) => i.id) } },
      orderBy: { createdAt: "asc" },
    });
    const users = await prisma.sysUser.findMany({
      where: { tenantId: req.authUser!.tenantId },
      select: { id: true, realName: true, role: true },
    });
    const userMap = Object.fromEntries(users.map((u) => [u.id, u]));

    return issues.map((i) => ({
      ...i,
      editorName: userMap[i.editorId]?.realName ?? i.editorId,
      reviewerName: i.reviewerId ? userMap[i.reviewerId]?.realName ?? i.reviewerId : null,
      approverName: i.approverId ? userMap[i.approverId]?.realName ?? i.approverId : null,
      approvals: approvals
        .filter((a) => a.issueId === i.id)
        .map((a) => ({ ...a, operatorName: userMap[a.operatorId]?.realName ?? a.operatorId })),
    }));
  });

  app.get("/api/internal/gov/issues/:id", { preHandler: [canRead] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const issue = await prisma.newsIssue.findUnique({ where: { id } });
    if (!issue) return reply.code(404).send({ error: "ISSUE_NOT_FOUND" });
    return issue;
  });

  // Step 1: 一键克隆上一期递增期号
  app.post("/api/internal/gov/issues/clone", { preHandler: [canWrite] }, async (req) => {
    const tenantId = req.authUser!.tenantId;
    const latest = await prisma.newsIssue.findFirst({
      where: { tenantId },
      orderBy: { issueNo: "desc" },
    });
    const newIssueNo = nextIssueNo(latest?.issueNo ?? null);
    const shortUrl = `https://pasb.gat.zj.gov.cn/s/${newIssueNo.split("-")[1] ?? Date.now().toString().slice(-3)}`;
    const targetUrl = `https://pasb.gat.zj.gov.cn/${newIssueNo.replace("-", "/")}`;
    const title = `平安时报 ${newIssueNo.replace("-", "年第")}期 | 浙江公安平安守护专栏`;
    const summary = latest?.summary ?? "浙江省公安厅新闻中心权威发布：聚焦反诈预警、交通安全与便民警务指南。";
    const chatbotId = latest?.chatbotId ?? "chatbot_zj_pasb";
    const recipientGroupId = latest?.recipientGroupId ?? "grp_prod_all_2027";
    const group = await prisma.recipientGroup.findUnique({ where: { id: recipientGroupId } });
    const targetCount = group?.totalCnt ?? 1000;
    const smsFallbackText = `【浙江省公安厅新闻中心】平安时报${newIssueNo.split("-")[1]}期速递，详见${shortUrl}`;

    const precheck = await runSixPointPrecheck({
      tenantId,
      chatbotId,
      title,
      summary,
      targetUrl,
      shortUrl,
      smsFallbackText,
      targetCount,
    });

    const created = await prisma.newsIssue.create({
      data: {
        tenantId,
        chatbotId,
        issueNo: newIssueNo,
        templateType: "COMMERCIAL",
        title,
        summary,
        coverMediaUrl: latest?.coverMediaUrl ?? "/images/pasb-cover-02.svg",
        targetUrl,
        shortUrl,
        cardPayloadJson: {
          cardType: "SINGLE_CARD",
          cards: [
            {
              title,
              description: summary,
              mediaUrl: latest?.coverMediaUrl ?? "/images/pasb-cover-02.svg",
              mediaContentType: "image/svg+xml",
              height: "MEDIUM_HEIGHT",
              orientation: "VERTICAL",
              suggestions: [
                { type: "urlAction", displayText: "阅读全文", url: targetUrl, postbackData: `read_${newIssueNo}` },
                { type: "dialerAction", displayText: "反诈热线", phoneNumber: "96110", postbackData: "call_96110" },
              ],
            },
          ],
          globalSuggestions: [],
        },
        fallbackMode: (latest?.fallbackMode ?? "MODE_A") as FallbackMode,
        smsFallbackText,
        recipientGroupId,
        targetCount,
        contentSha256: computeIssueDedupHash({ chatbotId, title, summary, targetUrl, recipientGroupId }),
        precheckJson: precheck as any,
        editorId: req.authUser!.id,
        status: IssueStatus.DRAFT,
      },
    });

    await writeAuditLog({
      tenantId,
      userId: req.authUser!.id,
      realName: req.authUser!.realName,
      module: "COMPOSE",
      action: "ISSUE_CLONED",
      targetId: created.id,
      clientIp: getClientIp(req),
      result: "SUCCESS",
      detailJson: { issueNo: newIssueNo, from: latest?.issueNo },
    });

    return created;
  });

  // AI 版式适配助手（生成 UP 2.4 单卡 + 70 字以内短信）
  app.post("/api/internal/gov/issues/ai-adapt", { preHandler: [canWrite] }, async (req) => {
    const body = (req.body ?? {}) as { title?: string; summary?: string; targetUrl?: string; issueNo?: string };
    const issueNo = body.issueNo ?? "2027-NEW";
    const shortSuffix = issueNo.split("-")[1] ?? "new";
    const shortUrl = `https://pasb.gat.zj.gov.cn/s/${shortSuffix}`;
    const rawTitle = (body.title ?? "平安时报本期导读").slice(0, 26);
    const smsBody = `【浙江省公安厅新闻中心】${rawTitle.slice(0, 18)}，详情${shortUrl}`;
    const calc = calculateSmsLength({ content: smsBody });
    return {
      shortUrl,
      smsFallbackText: calc.fullText,
      smsLength: calc.length,
      suggestedTitle: rawTitle,
      suggestedSummary: body.summary
        ? body.summary.slice(0, 120)
        : "浙江省公安厅新闻中心权威发布：为您精选最新平安资讯、反诈预警提醒与高频便民服务指南。",
    };
  });

  app.post("/api/internal/gov/issues", { preHandler: [canWrite] }, async (req, reply) => {
    const parsed = CreateOrUpdateIssueSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "BAD_REQUEST", issues: parsed.error.issues });
    }
    const d = parsed.data;
    const tenantId = req.authUser!.tenantId;
    const group = await prisma.recipientGroup.findUnique({ where: { id: d.recipientGroupId } });
    const targetCount = group?.totalCnt ?? 0;

    const precheck = await runSixPointPrecheck({
      tenantId,
      chatbotId: "chatbot_zj_pasb",
      title: d.title,
      summary: d.summary,
      targetUrl: d.targetUrl,
      shortUrl: d.shortUrl,
      smsFallbackText: d.smsFallbackText,
      cardPayloadJson: d.cardPayloadJson,
      targetCount,
    });

    const created = await prisma.newsIssue.create({
      data: {
        tenantId,
        chatbotId: "chatbot_zj_pasb",
        issueNo: d.issueNo,
        templateType: d.templateType,
        title: d.title,
        summary: d.summary,
        coverMediaUrl: d.coverMediaUrl,
        targetUrl: d.targetUrl,
        shortUrl: d.shortUrl,
        cardPayloadJson: (d.cardPayloadJson ?? { cardType: "SINGLE_CARD", cards: [], globalSuggestions: [] }) as any,
        aimTemplateId: d.aimTemplateId,
        vmsTemplateId: d.vmsTemplateId,
        fallbackMode: d.fallbackMode,
        smsFallbackText: d.smsFallbackText,
        recipientGroupId: d.recipientGroupId,
        targetCount,
        contentSha256: computeIssueDedupHash({
          chatbotId: "chatbot_zj_pasb",
          title: d.title,
          summary: d.summary,
          targetUrl: d.targetUrl,
          recipientGroupId: d.recipientGroupId,
        }),
        precheckJson: precheck as any,
        editorId: req.authUser!.id,
        emergencyFastTrack: d.emergencyFastTrack,
        status: IssueStatus.DRAFT,
      },
    });
    return created;
  });

  app.put("/api/internal/gov/issues/:id", { preHandler: [canWrite] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await prisma.newsIssue.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: "ISSUE_NOT_FOUND" });

    const parsed = CreateOrUpdateIssueSchema.partial().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "BAD_REQUEST", issues: parsed.error.issues });
    const d = parsed.data;
    const recipientGroupId = d.recipientGroupId ?? existing.recipientGroupId;
    const group = await prisma.recipientGroup.findUnique({ where: { id: recipientGroupId } });
    const targetCount = group?.totalCnt ?? existing.targetCount;

    const title = d.title ?? existing.title;
    const summary = d.summary ?? existing.summary;
    const targetUrl = d.targetUrl ?? existing.targetUrl;
    const shortUrl = d.shortUrl ?? existing.shortUrl;
    const smsFallbackText = d.smsFallbackText ?? existing.smsFallbackText;
    const nextCoverMediaUrl = d.coverMediaUrl ?? existing.coverMediaUrl;

    let nextCardPayload: any = d.cardPayloadJson ?? existing.cardPayloadJson;
    if (d.coverMediaUrl && nextCardPayload && typeof nextCardPayload === "object") {
      const cloned = { ...nextCardPayload };
      if (Array.isArray(cloned.cards) && cloned.cards.length > 0 && cloned.cards[0] && typeof cloned.cards[0] === "object") {
        cloned.cards = [{ ...cloned.cards[0], mediaUrl: nextCoverMediaUrl }, ...cloned.cards.slice(1)];
      }
      nextCardPayload = cloned;
    }

    const precheck = await runSixPointPrecheck({
      tenantId: existing.tenantId,
      chatbotId: existing.chatbotId,
      title,
      summary,
      targetUrl,
      shortUrl,
      smsFallbackText,
      cardPayloadJson: nextCardPayload,
      targetCount,
    });

    return prisma.newsIssue.update({
      where: { id },
      data: {
        title,
        summary,
        coverMediaUrl: nextCoverMediaUrl,
        targetUrl,
        shortUrl,
        cardPayloadJson: nextCardPayload,
        fallbackMode: d.fallbackMode ?? existing.fallbackMode,
        smsFallbackText,
        recipientGroupId,
        targetCount,
        emergencyFastTrack: d.emergencyFastTrack ?? existing.emergencyFastTrack,
        contentSha256: computeIssueDedupHash({
          chatbotId: existing.chatbotId,
          title,
          summary,
          targetUrl,
          recipientGroupId,
        }),
        precheckJson: precheck as any,
      },
    });
  });

  // 护栏 6：发前 6 项体检
  app.post("/api/internal/gov/issues/:id/precheck", { preHandler: [canWrite] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const issue = await prisma.newsIssue.findUnique({ where: { id } });
    if (!issue) return reply.code(404).send({ error: "ISSUE_NOT_FOUND" });
    const snap = await runSixPointPrecheck({
      tenantId: issue.tenantId,
      chatbotId: issue.chatbotId,
      title: issue.title,
      summary: issue.summary,
      targetUrl: issue.targetUrl,
      shortUrl: issue.shortUrl,
      smsFallbackText: issue.smsFallbackText,
      cardPayloadJson: issue.cardPayloadJson as any,
      targetCount: issue.targetCount,
    });
    await prisma.newsIssue.update({ where: { id }, data: { precheckJson: snap as any } });
    return snap;
  });

  // 路线 A：提交汇网 5G 消息卡片模板报备
  app.post("/api/internal/gov/issues/:id/huiwang-template", { preHandler: [canWrite] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const issue = await prisma.newsIssue.findUnique({ where: { id } });
    if (!issue) return reply.code(404).send({ error: "ISSUE_NOT_FOUND" });

    const { driver, config } = await createHuiwang5gDriverFromConfig();
    const coverUrl = (issue.coverMediaUrl || "").trim();
    if (/\.svg($|\?)/i.test(coverUrl)) {
      return reply.code(400).send({
        error: "UNSUPPORTED_TEMPLATE_MEDIA",
        message: "5G 消息运营商模板不支持 SVG 格式，请先点击「上传封面」上传 JPG / PNG / GIF 图片后再报备模板",
      });
    }

    let mediaField: {
      mediaType: "image/jpeg" | "image/gif" | "image/png";
      data?: string;
      fileUrl?: string;
    };

    if (coverUrl.startsWith("/api/internal/assets/")) {
      const key = decodeURIComponent(coverUrl.replace("/api/internal/assets/", ""));
      const obj = await getAssetBuffer(key);
      const mime = (obj.contentType || "").toLowerCase();
      if (mime.includes("svg") || mime.includes("webp")) {
        return reply.code(400).send({
          error: "UNSUPPORTED_TEMPLATE_MEDIA",
          message: "5G 消息运营商模板仅支持 JPG / PNG / GIF 图片，请重新上传后再报备模板",
        });
      }
      const normalizedMime: "image/jpeg" | "image/gif" | "image/png" = mime.includes("png")
        ? "image/png"
        : mime.includes("gif")
        ? "image/gif"
        : "image/jpeg";
      mediaField = {
        mediaType: normalizedMime,
        data: obj.body.toString("base64"),
      };
    } else if (/^https?:\/\//i.test(coverUrl)) {
      const lower = coverUrl.toLowerCase();
      if (lower.includes(".webp")) {
        return reply.code(400).send({
          error: "UNSUPPORTED_TEMPLATE_MEDIA",
          message: "5G 消息运营商模板仅支持 JPG / PNG / GIF 图片",
        });
      }
      mediaField = {
        mediaType: lower.includes(".png") ? "image/png" : lower.includes(".gif") ? "image/gif" : "image/jpeg",
        fileUrl: coverUrl,
      };
    } else {
      return reply.code(400).send({
        error: "UNSUPPORTED_TEMPLATE_MEDIA",
        message: "5G 消息运营商模板不支持本地 SVG 占位图，请先点击「上传封面」上传 JPG / PNG / GIF 图片后再报备模板",
      });
    }

    const res = await driver.createTemplate({
      name: `${issue.issueNo}-${issue.title}`.slice(0, 40),
      signName: config.signName,
      body: [
        {
          title: issue.title,
          text: issue.summary,
          ...mediaField,
          buttons: [
            { type: 2, name: "阅读全文", value: issue.targetUrl },
            { type: 3, name: "反诈热线", value: "96110" },
          ],
        },
      ],
      toSms: issue.smsFallbackText,
      autoRenew: config.autoRenew,
      extcode: config.extcode || undefined,
      callData: issue.id,
    });

    const currentPayload =
      issue.cardPayloadJson && typeof issue.cardPayloadJson === "object"
        ? (issue.cardPayloadJson as Record<string, unknown>)
        : {};
    const updated = await prisma.newsIssue.update({
      where: { id: issue.id },
      data: {
        cardPayloadJson: {
          ...currentPayload,
          huiwangTemplateId: res.templateId,
          huiwangTemplateStatus: "PENDING",
          huiwangTemplateMessage: res.message,
          huiwangSyncedAt: new Date().toISOString(),
        } as any,
      },
    });

    await writeAuditLog({
      tenantId: issue.tenantId,
      userId: req.authUser!.id,
      realName: req.authUser!.realName,
      module: "COMPOSE",
      action: "HUIWANG_TEMPLATE_SUBMITTED",
      targetId: issue.id,
      clientIp: getClientIp(req),
      result: "SUCCESS",
      detailJson: { issueNo: issue.issueNo, templateId: res.templateId },
    });

    return { templateId: res.templateId, status: "PENDING", message: res.message, issue: updated };
  });

  // 路线 A：查询汇网 5G 模板审核状态
  app.get("/api/internal/gov/issues/:id/huiwang-template/status", { preHandler: [canRead] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const issue = await prisma.newsIssue.findUnique({ where: { id } });
    if (!issue) return reply.code(404).send({ error: "ISSUE_NOT_FOUND" });

    const currentPayload =
      issue.cardPayloadJson && typeof issue.cardPayloadJson === "object"
        ? (issue.cardPayloadJson as Record<string, unknown>)
        : {};
    const templateId = Number(currentPayload.huiwangTemplateId);
    if (!Number.isFinite(templateId) || templateId <= 0) {
      return reply.code(400).send({ error: "TEMPLATE_NOT_SUBMITTED", message: "当前期次尚未提交汇网 5G 模板报备" });
    }

    const { driver } = await createHuiwang5gDriverFromConfig();
    const res = await driver.getTemplateStatus(templateId);
    const mapped = mapHuiwangTemplateStatus(res.status);

    await prisma.newsIssue.update({
      where: { id: issue.id },
      data: {
        cardPayloadJson: {
          ...currentPayload,
          huiwangTemplateId: templateId,
          huiwangTemplateStatus: mapped,
          huiwangTemplateMessage: res.message,
          huiwangSyncedAt: new Date().toISOString(),
        } as any,
      },
    });

    return { templateId, status: mapped, message: res.message };
  });

  // 护栏 1：发送到内部测试白名单解锁双锁
  app.post("/api/internal/gov/issues/:id/test-send", { preHandler: [canWrite] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const issue = await prisma.newsIssue.findUnique({ where: { id } });
    if (!issue) return reply.code(404).send({ error: "ISSUE_NOT_FOUND" });

    const precheck = await runSixPointPrecheck({
      tenantId: issue.tenantId,
      chatbotId: issue.chatbotId,
      title: issue.title,
      summary: issue.summary,
      targetUrl: issue.targetUrl,
      shortUrl: issue.shortUrl,
      smsFallbackText: issue.smsFallbackText,
      cardPayloadJson: issue.cardPayloadJson as any,
      targetCount: issue.targetCount,
    });
    if (!precheck.allPassed) {
      return reply.code(400).send({
        error: "PRECHECK_FAILED",
        message: "6 项发前体检未全部通过，请修正红灯项后再发送测试组",
        precheck,
      });
    }

    const testMembers = await prisma.recipientMember.findMany({ where: { groupId: "grp_test_whitelist" }, take: 12 });
    const hwCfg = await loadHuiwang5gRuntimeConfig();
    let dispatchMode: "MOCK" | "HUIWANG_LIVE" = "MOCK";

    if (hwCfg.configured && hwCfg.enabled && testMembers.length > 0) {
      dispatchMode = "HUIWANG_LIVE";
      const { driver } = await createHuiwang5gDriverFromConfig();
      const decrypted = testMembers.map((m) => ({
        member: m,
        mobile: decryptAes128Gcm(m.mobileEnc),
      }));
      const phoneList = decrypted.map((d) => d.mobile);
      const payloadObj =
        issue.cardPayloadJson && typeof issue.cardPayloadJson === "object"
          ? (issue.cardPayloadJson as Record<string, unknown>)
          : {};
      const tplId = Number(payloadObj.huiwangTemplateId);
      const tplApproved = payloadObj.huiwangTemplateStatus === "APPROVED" && Number.isFinite(tplId) && tplId > 0;
      const batchId = `TEST-${issue.issueNo}-${Date.now().toString().slice(-5)}`;

      const sendRes = tplApproved
        ? await driver.sendMessageMass({
            templateId: tplId,
            phoneList,
            fallcode: issue.fallbackMode === "MODE_B" ? 2 : 1,
            callData: batchId.slice(0, 64),
          })
        : await driver.sendPlainText({
            content: /^【[^】]+】/.test(issue.smsFallbackText)
              ? issue.smsFallbackText
              : `${hwCfg.signName}${issue.smsFallbackText}`,
            phoneList,
            callData: batchId.slice(0, 64),
          });
      const msgId = sendRes.msgIds[0] ?? batchId;

      for (let idx = 0; idx < decrypted.length; idx++) {
        const { member, mobile } = decrypted[idx];
        const parentMsgId = `PM-${batchId}-${idx + 1}`;
        await prisma.msgParentTask.create({
          data: {
            parentMsgId,
            tenantId: issue.tenantId,
            issueId: issue.id,
            batchId,
            mobileHash: member.mobileHash,
            mobileEnc: member.mobileEnc,
            mobileMask: member.mobileMask,
            carrier: member.carrier,
            fallbackMode: issue.fallbackMode,
            finalStatus: "PENDING",
            billCount: 0,
          },
        });
        await prisma.msgChildAttempt.create({
          data: {
            parentMsgId,
            attemptNo: 1,
            channelFormat: tplApproved ? "RCS_5G" : "SMS_TEXT",
            driverMode: "AGGREGATOR_API",
            channelConfigId: HUIWANG_5G_CHANNEL_ID,
            upstreamMsgId: `${msgId}:${mobile}`,
            sendStatus: "ACCEPTED",
          },
        });
      }
    } else {
      const driver = new MockFourNetDriver("CMCC");
      await driver.sendBatch({
        batchId: `TEST-${issue.issueNo}`,
        issueId: issue.id,
        chatbotUri: "sip:106805719999@botplatform.rcs.chinamobile.com",
        format: "RCS_5G",
        cardPayload: issue.cardPayloadJson,
        smsFallbackText: issue.smsFallbackText,
        rcsTimeoutSeconds: 60,
        items: testMembers.map((m, idx) => ({ parentMsgId: `TST-${idx}`, mobile: `138571090${String(idx).padStart(2, "0")}` })),
      });
    }

    const updated = await prisma.newsIssue.update({
      where: { id },
      data: {
        precheckJson: precheck as any,
        testVerifiedAt: new Date(),
        testVerifiedBy: req.authUser!.id,
        status: IssueStatus.TEST_VERIFIED,
      },
    });

    await writeAuditLog({
      tenantId: issue.tenantId,
      userId: req.authUser!.id,
      realName: req.authUser!.realName,
      module: "COMPOSE",
      action: "TEST_WHITELIST_VERIFIED",
      targetId: issue.id,
      clientIp: getClientIp(req),
      result: "SUCCESS",
      detailJson: { issueNo: issue.issueNo, testCount: testMembers.length, mode: dispatchMode },
    });

    return { ok: true, mode: dispatchMode, issue: updated, testSentCount: testMembers.length };
  });

  // 提交复审（校验护栏 1 + 5 + 6）
  app.post("/api/internal/gov/issues/:id/submit", { preHandler: [canWrite] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const issue = await prisma.newsIssue.findUnique({ where: { id } });
    if (!issue) return reply.code(404).send({ error: "ISSUE_NOT_FOUND" });

    assertTestGroupVerified(issue);

    const precheck = await runSixPointPrecheck({
      tenantId: issue.tenantId,
      chatbotId: issue.chatbotId,
      title: issue.title,
      summary: issue.summary,
      targetUrl: issue.targetUrl,
      shortUrl: issue.shortUrl,
      smsFallbackText: issue.smsFallbackText,
      cardPayloadJson: issue.cardPayloadJson as any,
      targetCount: issue.targetCount,
    });
    if (!precheck.allPassed) {
      throw new GuardrailError("GUARDRAIL_6_PRECHECK", "PRECHECK_FAILED", "6 项自动体检未全绿，禁止提交审批", 400);
    }

    const hash = await checkAndLockIssueDedup(redis, {
      chatbotId: issue.chatbotId,
      title: issue.title,
      summary: issue.summary,
      targetUrl: issue.targetUrl,
      recipientGroupId: issue.recipientGroupId,
      issueId: issue.id,
    });

    const updated = await prisma.newsIssue.update({
      where: { id },
      data: {
        status: IssueStatus.PENDING_REVIEW,
        contentSha256: hash,
        precheckJson: precheck as any,
      },
    });

    await writeAuditLog({
      tenantId: issue.tenantId,
      userId: req.authUser!.id,
      realName: req.authUser!.realName,
      module: "APPROVAL",
      action: "SUBMITTED_FOR_REVIEW",
      targetId: issue.id,
      clientIp: getClientIp(req),
      result: "SUCCESS",
      detailJson: { issueNo: issue.issueNo },
    });

    return updated;
  });

  // 处室复审（护栏 3 互斥）
  app.post("/api/internal/gov/issues/:id/review", { preHandler: [canWrite] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = IssueApprovalActionSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "BAD_REQUEST", issues: parsed.error.issues });

    const issue = await prisma.newsIssue.findUnique({ where: { id } });
    if (!issue) return reply.code(404).send({ error: "ISSUE_NOT_FOUND" });
    if (issue.status !== IssueStatus.PENDING_REVIEW) {
      return reply.code(409).send({ error: "INVALID_STATUS", message: `当前状态为 ${issue.status}，无法复审` });
    }

    assertThreeReviewMutex(issue, "REVIEW", req.authUser!.id);

    const nextStatus = parsed.data.decision === "APPROVED" ? IssueStatus.PENDING_APPROVAL : IssueStatus.REJECTED;
    const signCode = `REV-${issue.issueNo}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;

    await prisma.issueApproval.create({
      data: {
        issueId: issue.id,
        stage: "REVIEW",
        operatorId: req.authUser!.id,
        decision: parsed.data.decision,
        signCode,
        comment: parsed.data.comment ?? (parsed.data.decision === "APPROVED" ? "复审通过" : "复审驳回"),
      },
    });

    const updated = await prisma.newsIssue.update({
      where: { id },
      data: {
        status: nextStatus,
        reviewerId: req.authUser!.id,
      },
    });

    await writeAuditLog({
      tenantId: issue.tenantId,
      userId: req.authUser!.id,
      realName: req.authUser!.realName,
      module: "APPROVAL",
      action: parsed.data.decision === "APPROVED" ? "ISSUE_REVIEW_APPROVED" : "ISSUE_REVIEW_REJECTED",
      targetId: issue.id,
      clientIp: getClientIp(req),
      result: "SUCCESS",
      detailJson: { issueNo: issue.issueNo, signCode },
    });

    return updated;
  });

  // 分管领导终审（护栏 2 + 护栏 3 + 护栏 4 冷静期）
  app.post("/api/internal/gov/issues/:id/approve", { preHandler: [canWrite] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = IssueApprovalActionSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "BAD_REQUEST", issues: parsed.error.issues });

    const issue = await prisma.newsIssue.findUnique({ where: { id } });
    if (!issue) return reply.code(404).send({ error: "ISSUE_NOT_FOUND" });
    if (issue.status !== IssueStatus.PENDING_APPROVAL) {
      return reply.code(409).send({ error: "INVALID_STATUS", message: `当前状态为 ${issue.status}，无法终审` });
    }

    assertThreeReviewMutex(issue, "APPROVE", req.authUser!.id);

    const signCode = `APP-${issue.issueNo}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
    if (parsed.data.decision === "REJECTED") {
      await prisma.issueApproval.create({
        data: {
          issueId: issue.id,
          stage: "APPROVE",
          operatorId: req.authUser!.id,
          decision: "REJECTED",
          signCode,
          comment: parsed.data.comment ?? "终审驳回",
        },
      });
      return prisma.newsIssue.update({
        where: { id },
        data: { status: IssueStatus.REJECTED, approverId: req.authUser!.id },
      });
    }

    assertApprovalConfirmToken({
      issueNo: issue.issueNo,
      targetCount: issue.targetCount,
      confirmToken: parsed.data.confirmToken,
      expectedTargetCount: parsed.data.expectedTargetCount,
    });

    await prisma.issueApproval.create({
      data: {
        issueId: issue.id,
        stage: "APPROVE",
        operatorId: req.authUser!.id,
        decision: "APPROVED",
        signCode,
        comment: parsed.data.comment ?? "终审签发通过，进入冷静期",
      },
    });

    await prisma.newsIssue.update({
      where: { id },
      data: { approverId: req.authUser!.id },
    });

    const coolSeconds = issue.emergencyFastTrack ? 0 : (parsed.data.coolingSeconds ?? 300);
    const cool = await scheduleIssueCoolingDown(coolingQueue, redis, issue.id, coolSeconds);

    await writeAuditLog({
      tenantId: issue.tenantId,
      userId: req.authUser!.id,
      realName: req.authUser!.realName,
      module: "APPROVAL",
      action: "ISSUE_FINAL_APPROVED",
      targetId: issue.id,
      clientIp: getClientIp(req),
      result: "SUCCESS",
      detailJson: { issueNo: issue.issueNo, signCode, coolSeconds },
    });

    const fresh = await prisma.newsIssue.findUnique({ where: { id } });
    return { issue: fresh, ...cool, signCode };
  });

  // 冷静期一键紧急熔断撤回
  app.post("/api/internal/gov/issues/:id/revoke", { preHandler: [canWrite] }, async (req) => {
    const { id } = req.params as { id: string };
    const res = await revokeCoolingIssue(coolingQueue, redis, id);
    await writeAuditLog({
      tenantId: req.authUser!.tenantId,
      userId: req.authUser!.id,
      realName: req.authUser!.realName,
      module: "APPROVAL",
      action: "ISSUE_COOLING_REVOKED",
      targetId: id,
      clientIp: getClientIp(req),
      result: "SUCCESS",
      detailJson: res,
    });
    return res;
  });

  // 立即下发：若汇网 5G 已启用且本期模板已过审则走真实 5G 群发，否则走高仿真演示批次
  app.post("/api/internal/gov/issues/:id/dispatch-now", { preHandler: [canWrite] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const issue = await prisma.newsIssue.findUnique({ where: { id } });
    if (!issue) return reply.code(404).send({ error: "ISSUE_NOT_FOUND" });
    if (issue.status !== IssueStatus.COOLING_DOWN && issue.status !== IssueStatus.DISPATCHING) {
      return reply.code(409).send({ error: "INVALID_STATUS", message: "仅冷静期或发送中任务可立即下发" });
    }
    const existingJob = await coolingQueue.getJob(`cool_${issue.id}`);
    if (existingJob) await existingJob.remove().catch(() => {});

    const hwCfg = await loadHuiwang5gRuntimeConfig();
    const payloadObj =
      issue.cardPayloadJson && typeof issue.cardPayloadJson === "object"
        ? (issue.cardPayloadJson as Record<string, unknown>)
        : {};
    const tplId = Number(payloadObj.huiwangTemplateId);
    const tplApproved =
      payloadObj.huiwangTemplateStatus === "APPROVED" && Number.isFinite(tplId) && tplId > 0;

    if (hwCfg.configured && hwCfg.enabled && tplApproved) {
      const { driver } = await createHuiwang5gDriverFromConfig();
      const [members, blacklists, quarantines] = await Promise.all([
        prisma.recipientMember.findMany({ where: { groupId: issue.recipientGroupId } }),
        prisma.blacklist.findMany({ where: { tenantId: issue.tenantId }, select: { mobileHash: true } }),
        prisma.deadNumberQuarantine.findMany({ where: { status: "PAUSED" }, select: { mobileHash: true } }),
      ]);
      const blacklistSet = new Set(blacklists.map((b) => b.mobileHash));
      const quarantineSet = new Set(quarantines.map((q) => q.mobileHash));

      const batchId = `HW-${issue.issueNo}-${Date.now().toString().slice(-5)}`;
      const eligible: Array<{ member: (typeof members)[number]; mobile: string }> = [];
      let excluded = 0;

      for (const m of members) {
        if (blacklistSet.has(m.mobileHash) || quarantineSet.has(m.mobileHash)) {
          excluded++;
          await prisma.msgParentTask.create({
            data: {
              parentMsgId: `PM-${batchId}-EX-${excluded}`,
              tenantId: issue.tenantId,
              issueId: issue.id,
              batchId,
              mobileHash: m.mobileHash,
              mobileEnc: m.mobileEnc,
              mobileMask: m.mobileMask,
              carrier: m.carrier,
              fallbackMode: issue.fallbackMode,
              finalStatus: "EXCLUDED",
              excludeReason: blacklistSet.has(m.mobileHash) ? "EX_BLACK" : "EX_EMPTY",
              billCount: 0,
            },
          });
          continue;
        }
        eligible.push({ member: m, mobile: decryptAes128Gcm(m.mobileEnc) });
      }

      const fallcode: 0 | 1 | 2 = issue.fallbackMode === "MODE_B" ? 2 : 1;
      const msgIds: string[] = [];
      for (let i = 0; i < eligible.length; i += 10000) {
        const chunk = eligible.slice(i, i + 10000);
        const sendRes = await driver.sendMessageMass({
          templateId: tplId,
          phoneList: chunk.map((c) => c.mobile),
          fallcode,
          callData: batchId.slice(0, 64),
        });
        const msgId = sendRes.msgIds[0] ?? `${batchId}-${i}`;
        msgIds.push(msgId);
        const parentRows = chunk.map((c, idx) => ({
          parentMsgId: `PM-${batchId}-${i + idx + 1}`,
          tenantId: issue.tenantId,
          issueId: issue.id,
          batchId,
          mobileHash: c.member.mobileHash,
          mobileEnc: c.member.mobileEnc,
          mobileMask: c.member.mobileMask,
          carrier: c.member.carrier,
          fallbackMode: issue.fallbackMode,
          finalStatus: "PENDING",
          billCount: 0,
        }));
        const childRows = chunk.map((c, idx) => ({
          parentMsgId: `PM-${batchId}-${i + idx + 1}`,
          attemptNo: 1,
          channelFormat: "RCS_5G" as MessageFormat,
          driverMode: "AGGREGATOR_API" as const,
          channelConfigId: HUIWANG_5G_CHANNEL_ID,
          upstreamMsgId: `${msgId}:${c.mobile}`,
          sendStatus: "ACCEPTED",
        }));
        await prisma.msgParentTask.createMany({ data: parentRows, skipDuplicates: true });
        await prisma.msgChildAttempt.createMany({ data: childRows });
      }

      await prisma.newsIssue.update({
        where: { id: issue.id },
        data: { status: IssueStatus.DISPATCHING, coolingUntil: null },
      });

      const liveResult = {
        mode: "HUIWANG_LIVE",
        total: members.length,
        sent: eligible.length,
        excluded,
        msgIds,
      };
      await writeAuditLog({
        tenantId: issue.tenantId,
        userId: req.authUser!.id,
        realName: req.authUser!.realName,
        module: "DISPATCH",
        action: "ISSUE_DISPATCH_HUIWANG_LIVE",
        targetId: issue.id,
        clientIp: getClientIp(req),
        result: "SUCCESS",
        detailJson: liveResult,
      });
      return liveResult;
    }

    const stats = await dispatchIssueSimulatedBatch(issue.id, redis);
    await writeAuditLog({
      tenantId: issue.tenantId,
      userId: req.authUser!.id,
      realName: req.authUser!.realName,
      module: "DISPATCH",
      action: "ISSUE_DISPATCH_COMPLETED",
      targetId: issue.id,
      clientIp: getClientIp(req),
      result: "SUCCESS",
      detailJson: stats,
    });
    return stats;
  });

  // G3: 同表融合报表与结算 KPI
  app.get("/api/internal/gov/reports/overview", { preHandler: [canRead] }, async (req) => {
    const tenantId = req.authUser!.tenantId;
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const allTasks = await prisma.msgParentTask.findMany({
      where: { tenantId },
      select: {
        issueId: true,
        carrier: true,
        vendorBrand: true,
        finalChannel: true,
        finalStatus: true,
        isFallback: true,
        billCount: true,
        aimParsed: true,
        exposedPv: true,
        clickedPv: true,
      },
    });

    const total = allTasks.length;
    const delivered = allTasks.filter((t) => t.finalStatus === "DELIVRD").length;
    const excluded = allTasks.filter((t) => t.finalStatus === "EXCLUDED").length;
    const failed = allTasks.filter((t) => t.finalStatus === "FAILED").length;
    const rcsDirect = allTasks.filter((t) => t.finalChannel === "RCS_5G" && t.finalStatus === "DELIVRD").length;
    const aimDelivered = allTasks.filter((t) => t.finalChannel === "AIM_YUEXIN" && t.finalStatus === "DELIVRD").length;
    const smsDelivered = allTasks.filter((t) => t.finalChannel === "SMS_TEXT" && t.finalStatus === "DELIVRD").length;
    const aimParsedCnt = allTasks.filter((t) => t.aimParsed).length;
    const exposedPv = allTasks.reduce((acc, t) => acc + t.exposedPv, 0);
    const clickedPv = allTasks.reduce((acc, t) => acc + t.clickedPv, 0);
    const billCount = allTasks.reduce((acc, t) => acc + t.billCount, 0);
    const validDenominator = Math.max(1, total - excluded);
    const adjustedSuccessRate = Number((delivered / validDenominator).toFixed(4));
    const rcsRatio = delivered > 0 ? Number((rcsDirect / delivered).toFixed(4)) : 0;

    // 厂商级传播漏斗
    const vendorMap = new Map<string, { vendor: string; total: number; aimDelivered: number; aimParsed: number; exposedPv: number; clickedPv: number }>();
    for (const t of allTasks) {
      const v = t.vendorBrand ?? "OTHER";
      if (!vendorMap.has(v)) {
        vendorMap.set(v, { vendor: v, total: 0, aimDelivered: 0, aimParsed: 0, exposedPv: 0, clickedPv: 0 });
      }
      const row = vendorMap.get(v)!;
      row.total++;
      if (t.finalChannel === "AIM_YUEXIN" && t.finalStatus === "DELIVRD") row.aimDelivered++;
      if (t.aimParsed) row.aimParsed++;
      row.exposedPv += t.exposedPv;
      row.clickedPv += t.clickedPv;
    }

    // 期次同表融合明细
    const issues = await prisma.newsIssue.findMany({ where: { tenantId }, orderBy: { issueNo: "desc" } });
    const issueRows = issues.map((issue) => {
      const rows = allTasks.filter((t) => t.issueId === issue.id);
      const tCnt = rows.length;
      const dCnt = rows.filter((t) => t.finalStatus === "DELIVRD").length;
      const eCnt = rows.filter((t) => t.finalStatus === "EXCLUDED").length;
      const fCnt = rows.filter((t) => t.finalStatus === "FAILED").length;
      const rcsCnt = rows.filter((t) => t.finalChannel === "RCS_5G" && t.finalStatus === "DELIVRD").length;
      const aimCnt = rows.filter((t) => t.finalChannel === "AIM_YUEXIN" && t.finalStatus === "DELIVRD").length;
      const smsCnt = rows.filter((t) => t.finalChannel === "SMS_TEXT" && t.finalStatus === "DELIVRD").length;
      const pCnt = rows.filter((t) => t.aimParsed).length;
      const exp = rows.reduce((a, r) => a + r.exposedPv, 0);
      const clk = rows.reduce((a, r) => a + r.clickedPv, 0);
      return {
        issueId: issue.id,
        issueNo: issue.issueNo,
        title: issue.title,
        status: issue.status,
        total: tCnt,
        delivered: dCnt,
        excluded: eCnt,
        failed: fCnt,
        billCount: rows.reduce((a, r) => a + r.billCount, 0),
        adjustedSuccessRate: tCnt > eCnt ? Number((dCnt / (tCnt - eCnt)).toFixed(4)) : 0,
        rcsDirect: rcsCnt,
        aimDelivered: aimCnt,
        smsDelivered: smsCnt,
        aimParsed: pCnt,
        parseRate: aimCnt > 0 ? Number((pCnt / aimCnt).toFixed(4)) : 0,
        exposedPv: exp,
        clickedPv: clk,
      };
    });

    // 四网分布
    const carriers: CarrierCode[] = ["CMCC", "CTCC", "CUCC", "CBN"];
    const carrierStats = carriers.map((c) => {
      const rows = allTasks.filter((t) => t.carrier === c);
      const d = rows.filter((t) => t.finalStatus === "DELIVRD").length;
      const ex = rows.filter((t) => t.finalStatus === "EXCLUDED").length;
      return {
        carrier: c,
        total: rows.length,
        delivered: d,
        excluded: ex,
        successRate: rows.length > ex ? Number((d / (rows.length - ex)).toFixed(4)) : 0,
      };
    });

    return {
      kpi: {
        annualQuota: tenant.annualQuota,
        usedQuota: tenant.usedQuota,
        warnRatioYellow: tenant.warnRatioYellow,
        warnRatioRed: tenant.warnRatioRed,
        total,
        delivered,
        excluded,
        failed,
        billCount,
        adjustedSuccessRate,
        rcsDirect,
        aimDelivered,
        smsDelivered,
        rcsRatio,
        aimParsedCnt,
        exposedPv,
        clickedPv,
        estimatedSavedMsgs: Math.round(rcsDirect * 0.18 + aimDelivered * 0.12),
      },
      vendorFunnel: Array.from(vendorMap.values()),
      carrierStats,
      issueRows,
    };
  });

  // 3 秒全链路溯源抽屉
  app.get("/api/internal/gov/reports/trace", { preHandler: [canRead] }, async (req) => {
    const { q = "" } = (req.query ?? {}) as { q?: string };
    const keyword = q.trim();
    const isMobile = /^1[3-9]\d{9}$/.test(keyword);

    const parent = keyword
      ? await prisma.msgParentTask.findFirst({
          where: isMobile
            ? { mobileHash: blindIndexMobile(keyword) }
            : { OR: [{ parentMsgId: keyword }, { mobileMask: { contains: keyword } }] },
          orderBy: { submitTime: "desc" },
        })
      : await prisma.msgParentTask.findFirst({ orderBy: { submitTime: "desc" } });

    if (!parent) return { found: false, record: null };
    const attempts = await prisma.msgChildAttempt.findMany({
      where: { parentMsgId: parent.parentMsgId },
      orderBy: { attemptNo: "asc" },
    });
    return { found: true, record: { ...parent, attempts } };
  });

  // 异步导出任务管理器
  app.get("/api/internal/gov/exports", { preHandler: [canRead] }, async (req) => {
    return prisma.exportTask.findMany({
      where: { tenantId: req.authUser!.tenantId },
      orderBy: { createdAt: "desc" },
      take: 30,
    });
  });

  app.post("/api/internal/gov/exports", { preHandler: [canRead] }, async (req) => {
    const body = (req.body ?? {}) as { issueId?: string; includePlain?: boolean };
    const includePlain = Boolean(body.includePlain);
    const task = await prisma.exportTask.create({
      data: {
        tenantId: req.authUser!.tenantId,
        requesterId: req.authUser!.id,
        includePlain,
        filterJson: { issueId: body.issueId ?? undefined },
        status: includePlain ? "PENDING_APPROVAL" : "READY",
        expiresAt: new Date(Date.now() + 24 * 3600_000),
      },
    });
    if (!includePlain) {
      const built = await buildExportCsvForTask(task.id);
      await prisma.exportTask.update({
        where: { id: task.id },
        data: { fileSha256: built.fileSha256, fileUrl: `/api/internal/gov/exports/${task.id}/download` },
      });
    }
    return prisma.exportTask.findUnique({ where: { id: task.id } });
  });

  app.post(
    "/api/internal/gov/exports/:id/approve",
    { preHandler: [requireRoles(["SEC_ADMIN", "GOV_APPROVER"], "EXPORT_DUAL_APPROVAL")] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const task = await prisma.exportTask.findUnique({ where: { id } });
      if (!task) return reply.code(404).send({ error: "TASK_NOT_FOUND" });
      if (task.requesterId === req.authUser!.id) {
        return reply.code(403).send({ error: "DUAL_APPROVAL_CONFLICT", message: "明文导出申请人不可自批" });
      }
      await prisma.exportTask.update({
        where: { id },
        data: { approverId: req.authUser!.id, status: "READY", fileUrl: `/api/internal/gov/exports/${id}/download` },
      });
      const built = await buildExportCsvForTask(id);
      await prisma.exportTask.update({ where: { id }, data: { fileSha256: built.fileSha256 } });
      await writeAuditLog({
        tenantId: task.tenantId,
        userId: req.authUser!.id,
        realName: req.authUser!.realName,
        module: "REPORT_EXPORT",
        action: "PLAIN_EXPORT_APPROVED",
        targetId: id,
        clientIp: getClientIp(req),
        result: "SUCCESS",
        detailJson: { fileSha256: built.fileSha256, rowCount: built.rowCount },
      });
      return prisma.exportTask.findUnique({ where: { id } });
    }
  );

  app.get("/api/internal/gov/exports/:id/download", { preHandler: [canRead] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const built = await buildExportCsvForTask(id);
    reply
      .header("Content-Type", "text/csv; charset=utf-8")
      .header("Content-Disposition", `attachment; filename="xingmai-report-${id}.csv"`)
      .header("X-File-Sha256", built.fileSha256);
    return reply.send(built.csvContent);
  });

  // G4: 品牌与 3x4 菜单
  app.get("/api/internal/gov/brand", { preHandler: [canRead] }, async (req) => {
    const chatbot = await prisma.chatbot.findFirst({ where: { tenantId: req.authUser!.tenantId } });
    const bindings = chatbot
      ? await prisma.chatbotCarrierBinding.findMany({ where: { chatbotId: chatbot.id } })
      : [];
    return { chatbot, bindings };
  });

  app.put("/api/internal/gov/brand", { preHandler: [canWrite] }, async (req, reply) => {
    const body = (req.body ?? {}) as {
      brandName?: string;
      shortName?: string;
      signature?: string;
      description?: string;
      servicePhone?: string;
      menuJson?: unknown;
    };
    const chatbot = await prisma.chatbot.findFirst({ where: { tenantId: req.authUser!.tenantId } });
    if (!chatbot) return reply.code(404).send({ error: "CHATBOT_NOT_FOUND" });
    if (body.menuJson) {
      const check = validateChatbotMenu(body.menuJson);
      if (!check.valid) {
        return reply.code(400).send({ error: "MENU_INVALID", message: check.errors.join("；"), errors: check.errors });
      }
    }
    const updated = await prisma.chatbot.update({
      where: { id: chatbot.id },
      data: {
        brandName: body.brandName ?? chatbot.brandName,
        shortName: body.shortName ?? chatbot.shortName,
        signature: body.signature ?? chatbot.signature,
        description: body.description ?? chatbot.description,
        servicePhone: body.servicePhone ?? chatbot.servicePhone,
        menuJson: (body.menuJson ?? chatbot.menuJson) as any,
        activeVersion: { increment: 1 },
      },
    });
    return updated;
  });
}

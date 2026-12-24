import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import {
  CreateOrUpdateIssueSchema,
  IssueApprovalActionSchema,
  calculateSmsLength,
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
  prisma,
  protectMobile,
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
import { MockFourNetDriver, globalSandboxRegistry } from "@xingmai/channel-spi";
import { requireRoles } from "../../plugins/auth2fa.js";
import { getClientIp, writeAuditLog } from "../../plugins/auditLogger.js";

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

    const precheck = await runSixPointPrecheck({
      tenantId: existing.tenantId,
      chatbotId: existing.chatbotId,
      title,
      summary,
      targetUrl,
      shortUrl,
      smsFallbackText,
      cardPayloadJson: d.cardPayloadJson ?? (existing.cardPayloadJson as any),
      targetCount,
    });

    return prisma.newsIssue.update({
      where: { id },
      data: {
        title,
        summary,
        coverMediaUrl: d.coverMediaUrl ?? existing.coverMediaUrl,
        targetUrl,
        shortUrl,
        cardPayloadJson: (d.cardPayloadJson ?? existing.cardPayloadJson) as any,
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

    const driver = new MockFourNetDriver("CMCC");
    const testMembers = await prisma.recipientMember.findMany({ where: { groupId: "grp_test_whitelist" }, take: 12 });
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
      detailJson: { issueNo: issue.issueNo, testCount: testMembers.length },
    });

    return { ok: true, issue: updated, testSentCount: testMembers.length };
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

  // 演示跳过剩余冷静期立即完成四网投递与回落统计
  app.post("/api/internal/gov/issues/:id/dispatch-now", { preHandler: [canWrite] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const issue = await prisma.newsIssue.findUnique({ where: { id } });
    if (!issue) return reply.code(404).send({ error: "ISSUE_NOT_FOUND" });
    if (issue.status !== IssueStatus.COOLING_DOWN && issue.status !== IssueStatus.DISPATCHING) {
      return reply.code(409).send({ error: "INVALID_STATUS", message: "仅冷静期或发送中任务可立即下发" });
    }
    const existingJob = await coolingQueue.getJob(`cool_${issue.id}`);
    if (existingJob) await existingJob.remove().catch(() => {});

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

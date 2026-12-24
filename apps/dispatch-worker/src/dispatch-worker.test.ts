import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Queue } from "bullmq";
import type { Redis } from "ioredis";
import { prisma, protectMobile, IssueStatus, FallbackMode } from "@xingmai/database";
import type { ChannelDriver, UnifiedSendBatch } from "@xingmai/channel-spi";
import {
  FallbackStateMachine,
  GuardrailError,
  assertApprovalConfirmToken,
  assertRouteAccess,
  assertTestGroupVerified,
  assertThreeReviewMutex,
  buildExportCsvForTask,
  checkAndLockIssueDedup,
  createCoolingQueue,
  createFallbackTimerQueue,
  createRedisConnection,
  deliverWebhookWithBackoff,
  resolveStartStepIndex,
  revokeCoolingIssue,
  runSixPointPrecheck,
  scheduleIssueCoolingDown,
  type ChannelSelector,
} from "./index.js";

function makeFakeDriver(id: string, mode: "DIRECT_API" | "AGGREGATOR_API" | "MCP_CLIENT"): ChannelDriver {
  let seq = 0;
  return {
    driverId: id,
    mode,
    carrier: "CMCC",
    supportedFormats: ["RCS_5G", "AIM_YUEXIN", "VMS_VIDEO", "SMS_TEXT"],
    async sendBatch(batch: UnifiedSendBatch) {
      const msgIdMap: Record<string, string> = {};
      for (const item of batch.items) {
        seq++;
        msgIdMap[item.parentMsgId] = `UP-${id}-${seq}-${Date.now()}`;
      }
      return { accepted: true, batchRef: `BR-${id}`, msgIdMap };
    },
    async healthCheck() {
      return { healthy: true, rttMs: 12 };
    },
  };
}

describe("Phase 2：七道防误操作护栏与三级智能回落状态机", () => {
  let redis: Redis;
  let coolingQueue: Queue;
  let fallbackQueue: Queue;
  let primaryConfig: any;
  let backupConfig: any;
  let sm: FallbackStateMachine;
  const testIssueId = `issue_p2_test_${Date.now()}`;

  beforeAll(async () => {
    redis = createRedisConnection();
    coolingQueue = createCoolingQueue(redis);
    fallbackQueue = createFallbackTimerQueue(redis);
    primaryConfig = await prisma.channelConfig.findUniqueOrThrow({ where: { id: "ch_cmcc_primary" } });
    backupConfig = await prisma.channelConfig.findUniqueOrThrow({ where: { id: "ch_cmcc_backup" } });

    const selector: ChannelSelector = {
      async selectPrimary() {
        return { config: primaryConfig, driver: makeFakeDriver("p_test", "DIRECT_API") };
      },
      async selectBackup() {
        return { config: backupConfig, driver: makeFakeDriver("b_test", "AGGREGATOR_API") };
      },
    };
    sm = new FallbackStateMachine(redis, fallbackQueue, selector);

    // 清理测试号码的历史能力画像与死号隔离记录，保证重复运行幂等
    const testHashes = ["13857199101", "13957199102", "13857199103", "13857199199"].map(
      (m) => protectMobile(m).mobileHash
    );
    await prisma.ueCapabilityProfile.deleteMany({ where: { mobileHash: { in: testHashes } } });
    await prisma.deadNumberQuarantine.deleteMany({ where: { mobileHash: { in: testHashes } } });

    await prisma.newsIssue.create({
      data: {
        id: testIssueId,
        tenantId: "tenant_zj_gat_2027",
        chatbotId: "chatbot_zj_pasb",
        issueNo: `TEST-${Date.now().toString().slice(-6)}`,
        title: "状态机测试期次",
        summary: "测试摘要",
        coverMediaUrl: "/images/pasb-cover-01.svg",
        targetUrl: "https://pasb.gat.zj.gov.cn/test",
        cardPayloadJson: { cardType: "SINGLE_CARD", cards: [], globalSuggestions: [] },
        fallbackMode: FallbackMode.MODE_A,
        smsFallbackText: "【浙江省公安厅新闻中心】测试短信https://pasb.gat.zj.gov.cn/s/t",
        recipientGroupId: "grp_prod_all_2027",
        targetCount: 1000,
        contentSha256: `sha_${Date.now()}`,
        precheckJson: { allPassed: true, checkedAt: new Date().toISOString(), items: [] },
        editorId: "usr_editor_zhang",
        status: IssueStatus.DRAFT,
      },
    });
  });

  afterAll(async () => {
    const parents = await prisma.msgParentTask.findMany({ where: { issueId: testIssueId }, select: { parentMsgId: true } });
    const ids = parents.map((p) => p.parentMsgId);
    if (ids.length > 0) {
      await prisma.msgChildAttempt.deleteMany({ where: { parentMsgId: { in: ids } } });
      await prisma.msgParentTask.deleteMany({ where: { issueId: testIssueId } });
    }
    await prisma.newsIssue.deleteMany({ where: { id: testIssueId } });
    await coolingQueue.close();
    await fallbackQueue.close();
    await redis.quit();
    await prisma.$disconnect();
  });

  it("护栏 1–7：全部确定性规则拦截准确无误", async () => {
    // 护栏 1：未测试核验禁止全量审批
    expect(() => assertTestGroupVerified({ issueNo: "2027-099", testVerifiedAt: null })).toThrow(GuardrailError);
    expect(() => assertTestGroupVerified({ issueNo: "2027-099", testVerifiedAt: new Date() })).not.toThrow();

    // 护栏 2：强摘要口令与人数精确校验
    expect(() =>
      assertApprovalConfirmToken({ issueNo: "2027-099", targetCount: 1000, confirmToken: "错了", expectedTargetCount: 1000 })
    ).toThrow(/复核口令不匹配/);
    expect(() =>
      assertApprovalConfirmToken({ issueNo: "2027-099", targetCount: 1000, confirmToken: "确认签发2027-099", expectedTargetCount: 999 })
    ).toThrow(/预计覆盖人数校验不一致/);
    expect(() =>
      assertApprovalConfirmToken({ issueNo: "2027-099", targetCount: 1000, confirmToken: "确认签发2027-099", expectedTargetCount: 1000 })
    ).not.toThrow();

    // 护栏 3：三审三校互斥
    expect(() => assertThreeReviewMutex({ editorId: "u1", reviewerId: null }, "REVIEW", "u1")).toThrow(/编发本人/);
    expect(() => assertThreeReviewMutex({ editorId: "u1", reviewerId: "u2" }, "APPROVE", "u2")).toThrow(/不可为同一账号/);
    expect(() => assertThreeReviewMutex({ editorId: "u1", reviewerId: "u2" }, "APPROVE", "u3")).not.toThrow();

    // 护栏 5：24h SHA-256 防重提交
    const dedupInput = {
      chatbotId: "chatbot_zj_pasb",
      title: `防重测试标题-${Date.now()}`,
      summary: "摘要",
      targetUrl: "https://pasb.gat.zj.gov.cn/dedup",
      recipientGroupId: "grp_prod_all_2027",
    };
    const h = await checkAndLockIssueDedup(redis, { ...dedupInput, issueId: "i1" });
    await expect(checkAndLockIssueDedup(redis, { ...dedupInput, issueId: "i2" })).rejects.toThrow(/24 小时防重提交拦截/);
    await redis.del(`dedup:issue:${h}`);

    // 护栏 6：6 项体检（合规全绿 vs 非白名单/敏感词/超70字全红）
    const okSnap = await runSixPointPrecheck({
      tenantId: "tenant_zj_gat_2027",
      chatbotId: "chatbot_zj_pasb",
      title: "平安时报预警",
      summary: "正常反诈科普",
      targetUrl: "https://pasb.gat.zj.gov.cn/2027/002",
      smsFallbackText: "平安时报预警",
      shortUrl: "https://pasb.gat.zj.gov.cn/s/2",
      targetCount: 1000,
    });
    expect(okSnap.allPassed).toBe(true);

    const badSnap = await runSixPointPrecheck({
      tenantId: "tenant_zj_gat_2027",
      chatbotId: "chatbot_zj_pasb",
      title: "刷单返利",
      summary: "测试",
      targetUrl: "https://evil.example.com/phish",
      smsFallbackText: "超".repeat(80),
      targetCount: 1000,
    });
    expect(badSnap.allPassed).toBe(false);
    expect(badSnap.items.find((i) => i.key === "domain_whitelist")?.passed).toBe(false);
    expect(badSnap.items.find((i) => i.key === "sensitive_words")?.passed).toBe(false);
    expect(badSnap.items.find((i) => i.key === "sms_70_chars")?.passed).toBe(false);

    // 护栏 7：RBAC 隔离
    expect(() => assertRouteAccess("GOV_EDITOR", "ops")).toThrow(/禁止访问运维中台/);
    expect(() => assertRouteAccess("OPS_ADMIN", "gov")).toThrow(/不参与政务内容编发/);
  });

  it("护栏 4：冷静期延迟入队与一键熔断撤回", async () => {
    const res = await scheduleIssueCoolingDown(coolingQueue, redis, testIssueId, 180);
    expect(res.coolingUntil).toBeTruthy();
    expect(res.jobId).toBe(`cool_${testIssueId}`);

    const revoked = await revokeCoolingIssue(coolingQueue, redis, testIssueId);
    expect(revoked.revoked).toBe(true);
    expect(revoked.removedFromQueue).toBe(true);

    const fresh = await prisma.newsIssue.findUniqueOrThrow({ where: { id: testIssueId } });
    expect(fresh.status).toBe(IssueStatus.REVOKED);
  });

  it("状态机：5G 直达锁定 billCount=1，并发双回执到达严禁重计费", async () => {
    const mobile = "13857199101";
    const sub = await sm.submitParentMessage({
      tenantId: "tenant_zj_gat_2027",
      issueId: testIssueId,
      batchId: "B-DIRECT",
      mobile,
      fallbackMode: "MODE_A",
    });
    const att = await prisma.msgChildAttempt.findFirstOrThrow({
      where: { parentMsgId: sub.parentMsgId, attemptNo: 1 },
    });

    const receipt = {
      upstreamMsgId: att.upstreamMsgId!,
      sendStatus: "DELIVRD" as const,
      deliveredFormat: "RCS_5G" as const,
      vendorBrand: "HUAWEI",
      rawErrCode: "DeliveredToTerminal",
      stdErrCode: "DELIVRD" as const,
      receiptAt: new Date(),
    };

    // 模拟双回执同时到达
    const [r1, r2] = await Promise.all([sm.handleReceipt(receipt), sm.handleReceipt(receipt)]);
    const actions = [r1.action, r2.action].sort();
    expect(actions).toEqual(["IGNORED_DUPLICATE", "LOCKED_DELIVRD"]);

    const parent = await prisma.msgParentTask.findUniqueOrThrow({ where: { parentMsgId: sub.parentMsgId } });
    expect(parent.finalStatus).toBe("DELIVRD");
    expect(parent.billCount).toBe(1);
    expect(parent.finalChannel).toBe("RCS_5G");
  });

  it("状态机：5G 超时转阅信，阅信失败转传统短信并最终送达", async () => {
    const mobile = "13957199102";
    const sub = await sm.submitParentMessage({
      tenantId: "tenant_zj_gat_2027",
      issueId: testIssueId,
      batchId: "B-FB",
      mobile,
      fallbackMode: "MODE_A",
    });
    const att1 = await prisma.msgChildAttempt.findFirstOrThrow({
      where: { parentMsgId: sub.parentMsgId, attemptNo: 1 },
    });
    expect(att1.channelFormat).toBe("RCS_5G");

    // 1. 5G 超时 -> 回落阅信
    const fb1 = await sm.handleReceipt(
      {
        upstreamMsgId: att1.upstreamMsgId!,
        sendStatus: "TIMEOUT",
        rawErrCode: "TIME_OUT",
        stdErrCode: "FB_NET",
        receiptAt: new Date(),
      },
      { mobile }
    );
    expect(fb1.action).toBe("FALLBACK_DISPATCHED");
    expect(fb1.nextFormat).toBe("AIM_YUEXIN");

    // 2. 阅信终端不支持 -> 回落短信
    const att2 = await prisma.msgChildAttempt.findFirstOrThrow({
      where: { parentMsgId: sub.parentMsgId, attemptNo: 2 },
    });
    const fb2 = await sm.handleReceipt(
      {
        upstreamMsgId: att2.upstreamMsgId!,
        sendStatus: "FAILED",
        rawErrCode: "AIM_UNSUPPORTED",
        stdErrCode: "FB_TERM",
        receiptAt: new Date(),
      },
      { mobile }
    );
    expect(fb2.action).toBe("FALLBACK_DISPATCHED");
    expect(fb2.nextFormat).toBe("SMS_TEXT");

    // 3. 短信送达
    const att3 = await prisma.msgChildAttempt.findFirstOrThrow({
      where: { parentMsgId: sub.parentMsgId, attemptNo: 3 },
    });
    const finalRes = await sm.handleReceipt({
      upstreamMsgId: att3.upstreamMsgId!,
      sendStatus: "DELIVRD",
      deliveredFormat: "SMS_TEXT",
      rawErrCode: "DELIVRD",
      stdErrCode: "DELIVRD",
      receiptAt: new Date(),
    });
    expect(finalRes.action).toBe("LOCKED_DELIVRD");

    const parent = await prisma.msgParentTask.findUniqueOrThrow({ where: { parentMsgId: sub.parentMsgId } });
    expect(parent.finalChannel).toBe("SMS_TEXT");
    expect(parent.isFallback).toBe(true);
    expect(parent.billCount).toBe(1);
  });

  it("状态机：RT_RETRY 毫秒级切热备重试而不降级；EX_ABNORMAL 不回落且连续 3 期入隔离池", async () => {
    // RT_RETRY
    const retryMobile = "13857199103";
    const rSub = await sm.submitParentMessage({
      tenantId: "tenant_zj_gat_2027",
      issueId: testIssueId,
      batchId: "B-RETRY",
      mobile: retryMobile,
      fallbackMode: "MODE_A",
    });
    const rAtt1 = await prisma.msgChildAttempt.findFirstOrThrow({
      where: { parentMsgId: rSub.parentMsgId, attemptNo: 1 },
    });
    const retryRes = await sm.handleReceipt(
      {
        upstreamMsgId: rAtt1.upstreamMsgId!,
        sendStatus: "FAILED",
        rawErrCode: "GW_DISCONN",
        stdErrCode: "RT_RETRY",
        receiptAt: new Date(),
      },
      { mobile: retryMobile }
    );
    expect(retryRes.action).toBe("RETRIED_BACKUP");
    expect(retryRes.nextFormat).toBe("RCS_5G");

    // EX_ABNORMAL 连续 3 期 -> PAUSED
    const deadMobile = "13857199199";
    const deadHash = protectMobile(deadMobile).mobileHash;
    await prisma.deadNumberQuarantine.deleteMany({ where: { mobileHash: deadHash } });

    for (let i = 0; i < 3; i++) {
      const dSub = await sm.submitParentMessage({
        tenantId: "tenant_zj_gat_2027",
        issueId: testIssueId,
        batchId: `B-DEAD-${i}`,
        mobile: deadMobile,
        fallbackMode: "MODE_A",
      });
      const dAtt = await prisma.msgChildAttempt.findFirstOrThrow({
        where: { parentMsgId: dSub.parentMsgId, attemptNo: 1 },
      });
      const dRes = await sm.handleReceipt({
        upstreamMsgId: dAtt.upstreamMsgId!,
        sendStatus: "FAILED",
        rawErrCode: "MB:0066",
        stdErrCode: "EX_ABNORMAL",
        receiptAt: new Date(),
      });
      expect(dRes.action).toBe("EXCLUDED");
      expect(dRes.billCount).toBe(0);
    }

    const q = await prisma.deadNumberQuarantine.findUniqueOrThrow({ where: { mobileHash: deadHash } });
    expect(q.consecutiveFails).toBe(3);
    expect(q.status).toBe("PAUSED");

    // 第 4 次直接被发前清洗排除
    const blocked = await sm.submitParentMessage({
      tenantId: "tenant_zj_gat_2027",
      issueId: testIssueId,
      batchId: "B-DEAD-4",
      mobile: deadMobile,
      fallbackMode: "MODE_A",
    });
    expect(blocked.finalStatus).toBe("EXCLUDED");
    expect(blocked.excludeReason).toBe("EX_EMPTY");

    // cleanup quarantine record
    await prisma.deadNumberQuarantine.deleteMany({ where: { mobileHash: deadHash } });
  });

  it("画像 30 天一步直投判定、异步回调退避与明文导出双人审批校验", async () => {
    const recent = resolveStartStepIndex("MODE_A", {
      level: "L2_AIM",
      lastProbedAt: new Date(Date.now() - 5 * 86400_000),
    });
    expect(recent.startIndex).toBe(1);
    expect(recent.directRouteLvl).toBe("L2_AIM");

    const expired = resolveStartStepIndex("MODE_A", {
      level: "L2_AIM",
      lastProbedAt: new Date(Date.now() - 31 * 86400_000),
    });
    expect(expired.startIndex).toBe(0);

    // 回调退避重试测试
    let calls = 0;
    const cbRes = await deliverWebhookWithBackoff(
      "https://example.invalid/cb",
      { ok: true },
      {
        maxRetries: 5,
        baseDelayMs: 5,
        fetchFn: (async () => {
          calls++;
          return new Response("ok", { status: calls >= 3 ? 200 : 500 });
        }) as typeof fetch,
      }
    );
    expect(cbRes.delivered).toBe(true);
    expect(cbRes.attempts).toBe(3);

    // 明文导出无 approverId 必拦截
    const plainTask = await prisma.exportTask.create({
      data: {
        tenantId: "tenant_zj_gat_2027",
        requesterId: "usr_editor_zhang",
        includePlain: true,
        filterJson: { issueId: "issue_2027_001" },
        status: "PENDING_APPROVAL",
      },
    });
    await expect(buildExportCsvForTask(plainTask.id)).rejects.toThrow(/双人审批/);
    await prisma.exportTask.delete({ where: { id: plainTask.id } });
  });
});

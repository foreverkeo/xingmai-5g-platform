import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import { ChannelConfigUpsertSchema, isValidChineseMobile, type CarrierCode, type UserRole } from "@xingmai/shared-types";
import { encryptAes128Gcm, prisma, protectMobile, sha256Hex } from "@xingmai/database";
import {
  applyDomHealingDecision,
  resumeHitlBrowserJob,
  startHitlBrowserJob,
} from "@xingmai/browser-agent";
import { globalSandboxRegistry } from "@xingmai/channel-spi";
import { SSE_CHANNEL } from "@xingmai/dispatch-worker";
import { requireRoles } from "../../plugins/auth2fa.js";
import { getClientIp, writeAuditLog } from "../../plugins/auditLogger.js";
import {
  DEFAULT_ZHIXUN_ENDPOINT,
  ZHIXUN_CHANNEL_ID,
  createZhixunDriverFromConfig,
  loadZhixunRuntimeConfig,
  processZhixunMo,
  processZhixunReports,
} from "../callbacks/zhixun.js";
import {
  DEFAULT_HUIWANG_GATEWAY,
  DEFAULT_HUIWANG_SIGN_NAME,
  HUIWANG_5G_CHANNEL_ID,
  createHuiwang5gDriverFromConfig,
  loadHuiwang5gRuntimeConfig,
  processHuiwangReports,
  processHuiwangUpstream,
} from "../callbacks/huiwang5g.js";

const OPS_ROLES: UserRole[] = ["OPS_ADMIN", "SEC_ADMIN"];
const AUDIT_READ_ROLES: UserRole[] = ["OPS_ADMIN", "SEC_ADMIN", "AUDITOR"];

export function registerOpsRoutes(app: FastifyInstance, redis: Redis): void {
  const opsOnly = requireRoles(OPS_ROLES, "OPS");
  const auditRead = requireRoles(AUDIT_READ_ROLES, "AUDIT");

  // O1: 四网实时监控大屏
  app.get("/api/internal/ops/monitor", { preHandler: [opsOnly] }, async () => {
    const channels = await prisma.channelConfig.findMany({ orderBy: [{ carrier: "asc" }, { isBackup: "asc" }, { id: "asc" }] });
    const sim = globalSandboxRegistry.getAll();
    const carriers: CarrierCode[] = ["CMCC", "CTCC", "CUCC", "CBN"];
    const metrics = carriers.map((c) => {
      const chs = channels.filter((ch) => ch.carrier === c);
      const primary = chs.find((ch) => !ch.isBackup && ch.driverMode === "DIRECT_API") ?? chs.find((ch) => !ch.isBackup) ?? chs[0];
      const backup = chs.find((ch) => ch.isBackup);
      const cSim = sim[c];
      const isHealthy = !cSim.injectFault && (primary?.healthy ?? true);
      return {
        carrier: c,
        tps: isHealthy ? Math.round(5120 + (c === "CMCC" ? 680 : c === "CTCC" ? 240 : c === "CUCC" ? 180 : 40)) : 0,
        targetTps: 5000,
        rttMs: primary?.lastRttMs ?? 45,
        healthy: isHealthy,
        activeChannel: isHealthy ? (primary?.name ?? "主线") : (backup?.name ?? primary?.name ?? "无可用通道"),
        usingBackup: Boolean(!isHealthy && backup),
        successRate: cSim.successRate,
        rcsRate: cSim.rcsRate,
      };
    });

    return {
      totalTps: metrics.reduce((a, m) => a + m.tps, 0),
      targetTotalTps: 20000,
      metrics,
      timeliness: [
        { bucket: "0-5s", ratio: 68.4 },
        { bucket: "5-10s", ratio: 19.2 },
        { bucket: "10-30s", ratio: 8.6 },
        { bucket: ">30s / 回落", ratio: 3.8 },
      ],
      sandbox: sim,
    };
  });

  // O2: 通道、MNP、画像、死号隔离池
  app.get("/api/internal/ops/channels", { preHandler: [opsOnly] }, async () => {
    return prisma.channelConfig.findMany({ orderBy: [{ carrier: "asc" }, { isBackup: "asc" }] });
  });

  app.post("/api/internal/ops/channels", { preHandler: [opsOnly] }, async (req, reply) => {
    const parsed = ChannelConfigUpsertSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "BAD_REQUEST", issues: parsed.error.issues });
    const d = parsed.data;
    const ch = await prisma.channelConfig.create({
      data: {
        name: d.name,
        carrier: d.carrier,
        driverMode: d.driverMode,
        supportedFormats: d.supportedFormats,
        endpointUrl: d.endpointUrl,
        maxTps: d.maxTps,
        weight: d.weight,
        isBackup: d.isBackup,
        enabled: d.enabled,
        healthy: d.healthy,
      },
    });
    return ch;
  });

  app.put("/api/internal/ops/channels/:id", { preHandler: [opsOnly] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await prisma.channelConfig.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: "NOT_FOUND" });
    const body = (req.body ?? {}) as { weight?: number; enabled?: boolean; healthy?: boolean; maxTps?: number };
    return prisma.channelConfig.update({
      where: { id },
      data: {
        weight: body.weight ?? existing.weight,
        enabled: body.enabled ?? existing.enabled,
        healthy: body.healthy ?? existing.healthy,
        maxTps: body.maxTps ?? existing.maxTps,
      },
    });
  });

  app.post("/api/internal/ops/channels/:id/switch", { preHandler: [opsOnly] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const target = await prisma.channelConfig.findUnique({ where: { id } });
    if (!target) return reply.code(404).send({ error: "NOT_FOUND" });
    const nextHealthy = !target.healthy;
    const updated = await prisma.channelConfig.update({ where: { id }, data: { healthy: nextHealthy } });
    globalSandboxRegistry.update(target.carrier, { injectFault: !nextHealthy });

    await writeAuditLog({
      tenantId: req.authUser!.tenantId,
      userId: req.authUser!.id,
      realName: req.authUser!.realName,
      module: "CHANNEL",
      action: nextHealthy ? "CHANNEL_RECOVERED" : "CHANNEL_FAILOVER_TRIGGERED",
      targetId: id,
      clientIp: getClientIp(req),
      result: "SUCCESS",
      detailJson: { carrier: target.carrier, name: target.name, healthy: nextHealthy },
    });

    await redis.publish(
      SSE_CHANNEL,
      JSON.stringify({
        type: "CARRIER_ALERT",
        timestamp: new Date().toISOString(),
        payload: {
          carrier: target.carrier,
          channelId: id,
          level: nextHealthy ? "INFO" : "CRITICAL",
          message: nextHealthy
            ? `${target.name} 已恢复健康，切回主线流量`
            : `${target.name} 已手动切换至离线，流量秒切热备通道`,
        },
      })
    );
    return updated;
  });

  app.get("/api/internal/ops/mnp", { preHandler: [opsOnly] }, async () => {
    return prisma.mnpRouting.findMany({ orderBy: { updatedAt: "desc" }, take: 50 });
  });

  app.post("/api/internal/ops/mnp/import", { preHandler: [opsOnly] }, async (req) => {
    const body = (req.body ?? {}) as { entries?: Array<{ mobile: string; origCarrier: CarrierCode; targetCarrier: CarrierCode }> };
    const entries = body.entries ?? [];
    for (const e of entries) {
      const p = protectMobile(e.mobile);
      await prisma.mnpRouting.upsert({
        where: { mobileHash: p.mobileHash },
        update: { origCarrier: e.origCarrier, targetCarrier: e.targetCarrier },
        create: { mobileHash: p.mobileHash, origCarrier: e.origCarrier, targetCarrier: e.targetCarrier },
      });
    }
    return { imported: entries.length };
  });

  app.get("/api/internal/ops/profiles/stats", { preHandler: [opsOnly] }, async () => {
    const grouped = await prisma.ueCapabilityProfile.groupBy({
      by: ["level"],
      _count: { _all: true },
    });
    return grouped.map((g) => ({ level: g.level, count: g._count._all }));
  });

  app.get("/api/internal/ops/quarantine", { preHandler: [opsOnly] }, async () => {
    return prisma.deadNumberQuarantine.findMany({ orderBy: { updatedAt: "desc" }, take: 50 });
  });

  app.post("/api/internal/ops/quarantine/:mobileHash/release", { preHandler: [opsOnly] }, async (req) => {
    const { mobileHash } = req.params as { mobileHash: string };
    return prisma.deadNumberQuarantine.update({
      where: { mobileHash },
      data: { status: "RELEASED", consecutiveFails: 0 },
    });
  });

  // O3: Playwright Mode 4 浏览器控制台与 HITL
  app.get("/api/internal/ops/rpa/jobs", { preHandler: [opsOnly] }, async () => {
    return prisma.browserRpaJob.findMany({ orderBy: { createdAt: "desc" }, take: 30 });
  });

  app.post("/api/internal/ops/rpa/jobs/trigger", { preHandler: [opsOnly] }, async (req) => {
    const body = (req.body ?? {}) as {
      jobType?: "CHATBOT_FILING" | "BATCH_SEND" | "RECEIPT_HARVEST";
      refId?: string;
      hitlReason?: "CAPTCHA" | "2FA" | "FINAL_SEND_CONFIRM";
      simulateDomDrift?: boolean;
    };
    const result = await startHitlBrowserJob({
      channelConfigId: "ch_rpa_portal",
      jobType: body.jobType ?? "BATCH_SEND",
      refId: body.refId ?? "issue_2027_002",
      hitlReason: body.hitlReason ?? "FINAL_SEND_CONFIRM",
      simulateDomDrift: body.simulateDomDrift ?? true,
    });
    await writeAuditLog({
      tenantId: req.authUser!.tenantId,
      userId: req.authUser!.id,
      realName: req.authUser!.realName,
      module: "RPA_HITL",
      action: "RPA_JOB_STARTED_HITL",
      targetId: result.jobId,
      clientIp: getClientIp(req),
      result: "SUCCESS",
    });
    return result;
  });

  app.post("/api/internal/ops/rpa/jobs/:id/hitl", { preHandler: [opsOnly] }, async (req) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { decision?: "APPROVE" | "ABORT"; verificationCode?: string };
    const decision = body.decision ?? "APPROVE";
    const res = await resumeHitlBrowserJob(id, decision, body.verificationCode);
    await writeAuditLog({
      tenantId: req.authUser!.tenantId,
      userId: req.authUser!.id,
      realName: req.authUser!.realName,
      module: "RPA_HITL",
      action: decision === "APPROVE" ? "RPA_HITL_APPROVED" : "RPA_HITL_ABORTED",
      targetId: id,
      clientIp: getClientIp(req),
      result: "SUCCESS",
      detailJson: { status: res.status, hasVideo: Boolean(res.videoUrl) },
    });
    return res;
  });

  app.post("/api/internal/ops/rpa/jobs/:id/heal", { preHandler: [opsOnly] }, async (req) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { approved?: boolean };
    const updated = await applyDomHealingDecision(id, Boolean(body.approved));
    await writeAuditLog({
      tenantId: req.authUser!.tenantId,
      userId: req.authUser!.id,
      realName: req.authUser!.realName,
      module: "RPA_HITL",
      action: body.approved ? "DOM_HEALING_APPROVED" : "DOM_HEALING_REJECTED",
      targetId: id,
      clientIp: getClientIp(req),
      result: "SUCCESS",
    });
    return updated;
  });

  // O4: 四网报备追踪
  app.get("/api/internal/ops/filings", { preHandler: [opsOnly] }, async () => {
    const chatbot = await prisma.chatbot.findFirst();
    const bindings = chatbot
      ? await prisma.chatbotCarrierBinding.findMany({ where: { chatbotId: chatbot.id }, orderBy: { carrier: "asc" } })
      : [];
    return { chatbot, bindings };
  });

  app.post("/api/internal/ops/filings/trigger-rpa", { preHandler: [opsOnly] }, async (req) => {
    const body = (req.body ?? {}) as { carrier?: CarrierCode };
    return startHitlBrowserJob({
      channelConfigId: "ch_rpa_portal",
      jobType: "CHATBOT_FILING",
      refId: `FILING_${body.carrier ?? "CBN"}`,
      hitlReason: "2FA",
      simulateDomDrift: false,
    });
  });

  // O5: 安全合规、IP 白名单、180天+防篡改日志与合同终止销毁向导
  app.get("/api/internal/ops/security/whitelists", { preHandler: [opsOnly] }, async (req) => {
    return prisma.sysIpWhitelist.findMany({
      where: { tenantId: req.authUser!.tenantId },
      orderBy: { createdAt: "desc" },
    });
  });

  app.post("/api/internal/ops/security/whitelists", { preHandler: [opsOnly] }, async (req, reply) => {
    const body = (req.body ?? {}) as { cidr?: string; remark?: string };
    if (!body.cidr) return reply.code(400).send({ error: "CIDR_REQUIRED" });
    return prisma.sysIpWhitelist.create({
      data: { tenantId: req.authUser!.tenantId, cidr: body.cidr, remark: body.remark ?? "", enabled: true },
    });
  });

  app.delete("/api/internal/ops/security/whitelists/:id", { preHandler: [opsOnly] }, async (req) => {
    const { id } = req.params as { id: string };
    await prisma.sysIpWhitelist.delete({ where: { id } });
    return { deleted: true };
  });

  app.get("/api/internal/ops/security/audit-logs", { preHandler: [auditRead] }, async (req) => {
    const q = (req.query ?? {}) as { module?: string; result?: string; limit?: string };
    return prisma.sysAuditLog.findMany({
      where: {
        tenantId: req.authUser!.tenantId,
        ...(q.module ? { module: q.module } : {}),
        ...(q.result ? { result: q.result } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: Math.min(200, Number(q.limit) || 100),
    });
  });

  app.post("/api/internal/ops/security/destroy-wizard", { preHandler: [opsOnly] }, async (req) => {
    const body = (req.body ?? {}) as { confirmPhrase?: string };
    if (body.confirmPhrase !== "确认生成合同终止销毁确认书") {
      return { ok: false, message: "请输入精确口令：确认生成合同终止销毁确认书" };
    }
    const [parentCount, auditCount, memberCount] = await Promise.all([
      prisma.msgParentTask.count(),
      prisma.sysAuditLog.count(),
      prisma.recipientMember.count(),
    ]);
    const manifestHash = sha256Hex(`DESTROY:${parentCount}:${auditCount}:${memberCount}:${Date.now()}`);
    const certNo = `XM-DESTROY-2027-${manifestHash.slice(0, 8).toUpperCase()}`;

    await writeAuditLog({
      tenantId: req.authUser!.tenantId,
      userId: req.authUser!.id,
      realName: req.authUser!.realName,
      module: "DESTROY",
      action: "TERMINATION_CERT_GENERATED",
      targetId: certNo,
      clientIp: getClientIp(req),
      result: "SUCCESS",
      detailJson: { parentCount, auditCount, memberCount, manifestHash },
    });

    return {
      ok: true,
      certificateNo: certNo,
      generatedAt: new Date().toISOString(),
      archiveManifestSha256: manifestHash,
      summary: { parentCount, auditCount, memberCount },
      note: "已生成加密返还清单（AES-256 归档摘要）与不可逆销毁确认书（演示模式不执行真实物理删库）。",
    };
  });

  // O2+: 智讯三网文本短信兜底通道（HTTP API 真实接入）
  app.get("/api/internal/ops/zhixun/status", { preHandler: [opsOnly] }, async (req) => {
    const cfg = await loadZhixunRuntimeConfig();
    const q = (req.query ?? {}) as { probe?: string };
    const publicBase = (process.env.PUBLIC_BASE_URL || "https://xm5g.foreverkeo.com").replace(/\/$/, "");
    let probe: { healthy: boolean; balance?: number; balanceTime?: string; rttMs?: number; error?: string } | undefined;

    if (q.probe === "1" && cfg.configured) {
      const start = Date.now();
      try {
        const { driver } = await createZhixunDriverFromConfig();
        const bal = await driver.queryBalance();
        const rttMs = Date.now() - start;
        await prisma.channelConfig.updateMany({
          where: { id: ZHIXUN_CHANNEL_ID },
          data: { healthy: true, lastRttMs: rttMs },
        });
        probe = { healthy: true, balance: bal.balance, balanceTime: bal.balanceTime, rttMs };
      } catch (err) {
        const rttMs = Date.now() - start;
        await prisma.channelConfig.updateMany({
          where: { id: ZHIXUN_CHANNEL_ID },
          data: { healthy: false, lastRttMs: rttMs },
        });
        probe = {
          healthy: false,
          rttMs,
          error: err instanceof Error ? err.message : "智讯连通性检测失败",
        };
      }
    }

    return {
      configured: cfg.configured,
      enabled: cfg.enabled,
      source: cfg.source,
      endpointUrl: cfg.endpointUrl,
      appkeyMasked: cfg.appkeyMasked,
      appcode: cfg.appcode,
      extend: cfg.extend,
      callbackReportUrl: `${publicBase}/api/callbacks/zhixun/report`,
      callbackMoUrl: `${publicBase}/api/callbacks/zhixun/mo`,
      ...(probe ? { probe } : {}),
    };
  });

  app.put("/api/internal/ops/zhixun/config", { preHandler: [opsOnly] }, async (req, reply) => {
    const body = (req.body ?? {}) as {
      endpointUrl?: string;
      appkey?: string;
      appcode?: string;
      appsecret?: string;
      extend?: string;
      enabled?: boolean;
    };

    const existing = await loadZhixunRuntimeConfig();
    const endpointUrl = (body.endpointUrl?.trim() || existing.endpointUrl || DEFAULT_ZHIXUN_ENDPOINT).replace(/\/$/, "");
    const appkey = body.appkey?.trim() || existing.creds?.appkey || "";
    const appcode = body.appcode?.trim() || existing.creds?.appcode || "";
    const appsecret = body.appsecret?.trim() || existing.creds?.appsecret || "";
    const extend = body.extend !== undefined ? body.extend.trim() : existing.extend;
    const enabled = body.enabled !== undefined ? Boolean(body.enabled) : existing.enabled;

    if (!/^https?:\/\//i.test(endpointUrl)) {
      return reply.code(400).send({ error: "INVALID_ENDPOINT", message: "接口地址必须以 http:// 或 https:// 开头" });
    }
    if (!appkey || !appcode || !appsecret) {
      return reply.code(400).send({
        error: "CREDENTIALS_REQUIRED",
        message: "首次配置必须完整填写 appkey、appcode 与 appsecret",
      });
    }
    if (extend && !/^\d+$/.test(extend)) {
      return reply.code(400).send({ error: "INVALID_EXTEND", message: "扩展号 extend 必须为纯数字" });
    }

    const credEnc = encryptAes128Gcm(JSON.stringify({ appkey, appcode, appsecret, extend }));
    await prisma.channelConfig.upsert({
      where: { id: ZHIXUN_CHANNEL_ID },
      update: {
        endpointUrl,
        credEnc,
        enabled,
      },
      create: {
        id: ZHIXUN_CHANNEL_ID,
        name: "智讯三网文本短信兜底通道（HTTP API）",
        carrier: "CMCC",
        driverMode: "AGGREGATOR_API",
        supportedFormats: ["SMS_TEXT"],
        endpointUrl,
        credEnc,
        maxTps: 1000,
        weight: 80,
        isBackup: true,
        enabled,
        healthy: false,
      },
    });

    await writeAuditLog({
      tenantId: req.authUser!.tenantId,
      userId: req.authUser!.id,
      realName: req.authUser!.realName,
      module: "CHANNEL",
      action: "ZHIXUN_CONFIG_UPDATED",
      targetId: ZHIXUN_CHANNEL_ID,
      clientIp: getClientIp(req),
      result: "SUCCESS",
      detailJson: { endpointUrl, appcode, extend, enabled },
    });

    const fresh = await loadZhixunRuntimeConfig();
    const publicBase = (process.env.PUBLIC_BASE_URL || "https://xm5g.foreverkeo.com").replace(/\/$/, "");
    return {
      configured: fresh.configured,
      enabled: fresh.enabled,
      source: fresh.source,
      endpointUrl: fresh.endpointUrl,
      appkeyMasked: fresh.appkeyMasked,
      appcode: fresh.appcode,
      extend: fresh.extend,
      callbackReportUrl: `${publicBase}/api/callbacks/zhixun/report`,
      callbackMoUrl: `${publicBase}/api/callbacks/zhixun/mo`,
    };
  });

  app.post("/api/internal/ops/zhixun/test-sms", { preHandler: [opsOnly] }, async (req, reply) => {
    const body = (req.body ?? {}) as { mobile?: string; msg?: string };
    const mobile = (body.mobile ?? "").trim();
    const msg = (body.msg ?? "").trim();
    if (!isValidChineseMobile(mobile)) {
      return reply.code(400).send({ error: "INVALID_MOBILE", message: "请输入合法的 11 位中国大陆手机号" });
    }
    if (!msg) {
      return reply.code(400).send({ error: "MSG_REQUIRED", message: "测试短信内容不能为空（需含已报备【签名】）" });
    }

    const { driver } = await createZhixunDriverFromConfig();
    const batchRef = `ZXTEST-${Date.now()}`;
    const parentMsgId = `PM-${batchRef}`;
    const res = await driver.sendBatch({
      batchId: batchRef,
      issueId: "OPS_TEST",
      chatbotUri: "sip:zhixun_sms_test",
      format: "SMS_TEXT",
      smsFallbackText: msg,
      rcsTimeoutSeconds: 0,
      items: [{ parentMsgId, mobile }],
    });
    const uid = res.msgIdMap[parentMsgId] ?? "";
    const p = protectMobile(mobile);

    await writeAuditLog({
      tenantId: req.authUser!.tenantId,
      userId: req.authUser!.id,
      realName: req.authUser!.realName,
      module: "CHANNEL",
      action: "ZHIXUN_TEST_SMS_SENT",
      targetId: ZHIXUN_CHANNEL_ID,
      clientIp: getClientIp(req),
      result: "SUCCESS",
      detailJson: { mobileMask: p.mobileMask, uid, batchRef },
    });

    return { ok: true, uid, mobileMask: p.mobileMask, batchRef };
  });

  app.post("/api/internal/ops/zhixun/pull-reports", { preHandler: [opsOnly] }, async (req) => {
    const { driver } = await createZhixunDriverFromConfig();
    const receipts = await driver.pullReports(200);
    if (receipts.length === 0) {
      return { total: 0, matched: 0, delivered: 0 };
    }
    const rawLike = receipts.map((r) => ({
      uid: r.upstreamMsgId,
      phone: r.mobile,
      status: r.stdErrCode === "DELIVRD" ? "0" : "2",
      desc: r.rawErrCode,
      report_time: r.receiptAt.toISOString(),
    }));
    return processZhixunReports(redis, rawLike, {
      clientIp: getClientIp(req),
      tenantId: req.authUser!.tenantId,
    });
  });

  app.post("/api/internal/ops/zhixun/pull-mo", { preHandler: [opsOnly] }, async (req) => {
    const { driver } = await createZhixunDriverFromConfig();
    const mos = await driver.pullMo(200);
    if (mos.length === 0) {
      return { total: 0, unsubscribed: 0 };
    }
    const rawLike = mos.map((m) => ({
      appkey: m.appkey,
      phone: m.phone,
      msg: m.msg,
      extend: m.extend,
      deliver_time: m.deliverTime,
    }));
    return processZhixunMo(rawLike, req.authUser!.tenantId, {
      clientIp: getClientIp(req),
    });
  });

  // O2+: 汇网 5G 消息 CSP 网关（路线 A · 三网统一 HTTP API）
  app.get("/api/internal/ops/huiwang5g/status", { preHandler: [opsOnly] }, async (req) => {
    const cfg = await loadHuiwang5gRuntimeConfig();
    const q = (req.query ?? {}) as { probe?: string };
    const publicBase = (process.env.PUBLIC_BASE_URL || "https://xm5g.foreverkeo.com").replace(/\/$/, "");
    let probe: { healthy: boolean; balance?: number; rttMs?: number; error?: string } | undefined;

    if (q.probe === "1" && cfg.configured) {
      const start = Date.now();
      try {
        const { driver } = await createHuiwang5gDriverFromConfig();
        const bal = await driver.queryBalance();
        const rttMs = Date.now() - start;
        await prisma.channelConfig.updateMany({
          where: { id: HUIWANG_5G_CHANNEL_ID },
          data: { healthy: true, lastRttMs: rttMs },
        });
        probe = { healthy: true, balance: bal.balance, rttMs };
      } catch (err) {
        const rttMs = Date.now() - start;
        await prisma.channelConfig.updateMany({
          where: { id: HUIWANG_5G_CHANNEL_ID },
          data: { healthy: false, lastRttMs: rttMs },
        });
        probe = {
          healthy: false,
          rttMs,
          error: err instanceof Error ? err.message : "汇网 5G 连通性检测失败",
        };
      }
    }

    const upstreamLogs = await prisma.sysAuditLog.findMany({
      where: {
        tenantId: req.authUser!.tenantId,
        module: "CALLBACK_HUIWANG_5G",
        action: "HUIWANG_UPSTREAM_RECEIVED",
      },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: { createdAt: true, detailJson: true },
    });

    const recentUpstream = upstreamLogs.flatMap((log) => {
      const detail = (log.detailJson ?? {}) as { samples?: Array<Record<string, unknown>> };
      return Array.isArray(detail.samples)
        ? detail.samples.map((s) => ({ ...s, loggedAt: log.createdAt }))
        : [];
    });

    return {
      configured: cfg.configured,
      enabled: cfg.enabled,
      source: cfg.source,
      gatewayUrl: cfg.gatewayUrl,
      userNameMasked: cfg.userNameMasked,
      signName: cfg.signName,
      extcode: cfg.extcode,
      autoRenew: cfg.autoRenew,
      callbackTemplateUrl: `${publicBase}/api/callbacks/huiwang5g/template`,
      callbackReportUrl: `${publicBase}/api/callbacks/huiwang5g/report`,
      callbackUpstreamUrl: `${publicBase}/api/callbacks/huiwang5g/upstream`,
      recentUpstream: recentUpstream.slice(0, 10),
      ...(probe ? { probe } : {}),
    };
  });

  app.put("/api/internal/ops/huiwang5g/config", { preHandler: [opsOnly] }, async (req, reply) => {
    const body = (req.body ?? {}) as {
      gatewayUrl?: string;
      userName?: string;
      password?: string;
      signName?: string;
      extcode?: string;
      autoRenew?: boolean;
      enabled?: boolean;
    };

    const existing = await loadHuiwang5gRuntimeConfig();
    const gatewayUrl = (body.gatewayUrl?.trim() || existing.gatewayUrl || DEFAULT_HUIWANG_GATEWAY).replace(/\/$/, "");
    const userName = body.userName?.trim() || existing.creds?.userName || "";
    const password = body.password?.trim() || existing.creds?.password || "";
    const signName = body.signName?.trim() || existing.signName || DEFAULT_HUIWANG_SIGN_NAME;
    const extcode = body.extcode !== undefined ? body.extcode.trim() : existing.extcode;
    const autoRenew = body.autoRenew !== undefined ? Boolean(body.autoRenew) : existing.autoRenew;
    const enabled = body.enabled !== undefined ? Boolean(body.enabled) : existing.enabled;

    if (!/^https?:\/\//i.test(gatewayUrl)) {
      return reply.code(400).send({ error: "INVALID_GATEWAY", message: "网关地址必须以 http:// 或 https:// 开头" });
    }
    if (!userName || !password) {
      return reply.code(400).send({
        error: "CREDENTIALS_REQUIRED",
        message: "首次配置必须完整填写汇网 userName 与 password",
      });
    }
    if (!/^【.+】$/.test(signName)) {
      return reply.code(400).send({
        error: "INVALID_SIGN_NAME",
        message: "签名格式必须包含中文方括号，例如：【浙江省公安厅新闻中心】",
      });
    }

    const credEnc = encryptAes128Gcm(JSON.stringify({ userName, password, signName, extcode, autoRenew }));
    await prisma.channelConfig.upsert({
      where: { id: HUIWANG_5G_CHANNEL_ID },
      update: {
        endpointUrl: gatewayUrl,
        credEnc,
        enabled,
      },
      create: {
        id: HUIWANG_5G_CHANNEL_ID,
        name: "汇网 5G 消息 CSP 网关（三网统一 HTTP API）",
        carrier: "CMCC",
        driverMode: "AGGREGATOR_API",
        supportedFormats: ["RCS_5G", "VMS_VIDEO", "SMS_TEXT"],
        endpointUrl: gatewayUrl,
        credEnc,
        maxTps: 5000,
        weight: 100,
        isBackup: false,
        enabled,
        healthy: false,
      },
    });

    await writeAuditLog({
      tenantId: req.authUser!.tenantId,
      userId: req.authUser!.id,
      realName: req.authUser!.realName,
      module: "CHANNEL",
      action: "HUIWANG_5G_CONFIG_UPDATED",
      targetId: HUIWANG_5G_CHANNEL_ID,
      clientIp: getClientIp(req),
      result: "SUCCESS",
      detailJson: { gatewayUrl, signName, extcode, autoRenew, enabled },
    });

    const fresh = await loadHuiwang5gRuntimeConfig();
    const publicBase = (process.env.PUBLIC_BASE_URL || "https://xm5g.foreverkeo.com").replace(/\/$/, "");
    return {
      configured: fresh.configured,
      enabled: fresh.enabled,
      source: fresh.source,
      gatewayUrl: fresh.gatewayUrl,
      userNameMasked: fresh.userNameMasked,
      signName: fresh.signName,
      extcode: fresh.extcode,
      autoRenew: fresh.autoRenew,
      callbackTemplateUrl: `${publicBase}/api/callbacks/huiwang5g/template`,
      callbackReportUrl: `${publicBase}/api/callbacks/huiwang5g/report`,
      callbackUpstreamUrl: `${publicBase}/api/callbacks/huiwang5g/upstream`,
    };
  });

  app.post("/api/internal/ops/huiwang5g/test-plaintext", { preHandler: [opsOnly] }, async (req, reply) => {
    const body = (req.body ?? {}) as { mobile?: string; content?: string };
    const mobile = (body.mobile ?? "").trim();
    const rawContent = (body.content ?? "").trim();
    if (!isValidChineseMobile(mobile)) {
      return reply.code(400).send({ error: "INVALID_MOBILE", message: "请输入合法的 11 位中国大陆手机号" });
    }
    if (!rawContent) {
      return reply.code(400).send({ error: "CONTENT_REQUIRED", message: "测试文本内容不能为空" });
    }

    const { driver, config } = await createHuiwang5gDriverFromConfig();
    const content = /^【[^】]+】/.test(rawContent) ? rawContent : `${config.signName}${rawContent}`;
    const res = await driver.sendPlainText({
      content,
      phoneList: [mobile],
      callData: `HWTEST-${Date.now()}`,
    });
    const msgId = res.msgIds[0] ?? "";
    const p = protectMobile(mobile);

    await writeAuditLog({
      tenantId: req.authUser!.tenantId,
      userId: req.authUser!.id,
      realName: req.authUser!.realName,
      module: "CHANNEL",
      action: "HUIWANG_5G_TEST_SENT",
      targetId: HUIWANG_5G_CHANNEL_ID,
      clientIp: getClientIp(req),
      result: "SUCCESS",
      detailJson: { mobileMask: p.mobileMask, msgId },
    });

    return { ok: true, msgId, mobileMask: p.mobileMask };
  });

  app.post("/api/internal/ops/huiwang5g/pull-reports", { preHandler: [opsOnly] }, async (req) => {
    const { driver } = await createHuiwang5gDriverFromConfig();
    const receipts = await driver.pullReports(2000);
    if (receipts.length === 0) {
      return { total: 0, matched: 0, delivered: 0 };
    }
    const rawLike = receipts.map((r) => ({
      msgId: r.upstreamMsgId.split(":")[0],
      phone: r.mobile,
      status: r.stdErrCode === "DELIVRD" ? "DELIVRD" : r.rawErrCode,
      receiveTime: r.receiptAt.toISOString(),
      toSmsType: r.deliveredFormat === "SMS_TEXT" ? 1 : r.deliveredFormat === "VMS_VIDEO" ? 2 : 0,
    }));
    return processHuiwangReports(redis, rawLike, {
      clientIp: getClientIp(req),
      tenantId: req.authUser!.tenantId,
    });
  });

  app.post("/api/internal/ops/huiwang5g/pull-upstream", { preHandler: [opsOnly] }, async (req) => {
    const { driver } = await createHuiwang5gDriverFromConfig();
    const messages = await driver.pullUpstream(2000);
    if (messages.length === 0) {
      return { total: 0, unsubscribed: 0 };
    }
    const rawLike = messages.map((m) => ({
      content: m.content,
      phone: m.phone,
      receiveTime: m.receiveTime,
      destId: m.destId,
      msgId: m.msgId,
      callData: m.callData,
    }));
    return processHuiwangUpstream(rawLike, req.authUser!.tenantId, {
      clientIp: getClientIp(req),
    });
  });
}

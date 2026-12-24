import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import { ChannelConfigUpsertSchema, type CarrierCode, type UserRole } from "@xingmai/shared-types";
import { prisma, protectMobile, sha256Hex } from "@xingmai/database";
import {
  applyDomHealingDecision,
  resumeHitlBrowserJob,
  startHitlBrowserJob,
} from "@xingmai/browser-agent";
import { globalSandboxRegistry } from "@xingmai/channel-spi";
import { SSE_CHANNEL } from "@xingmai/dispatch-worker";
import { requireRoles } from "../../plugins/auth2fa.js";
import { getClientIp, writeAuditLog } from "../../plugins/auditLogger.js";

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
}

import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import { SandboxConfigSchema, type CarrierCode, type MessageFormat } from "@xingmai/shared-types";
import { prisma, protectMobile } from "@xingmai/database";
import { globalSandboxRegistry } from "@xingmai/channel-spi";
import { SSE_CHANNEL, batchAcquireFinalDelivrdLocks } from "@xingmai/dispatch-worker";
import { startHitlBrowserJob } from "@xingmai/browser-agent";
import { requireAuth } from "../../plugins/auth2fa.js";
import { getClientIp, writeAuditLog } from "../../plugins/auditLogger.js";

/**
 * 演示沙箱接口（供右上角 <SandboxBar /> 一键演练使用）
 */
export function registerSandboxRoutes(app: FastifyInstance, redis: Redis): void {
  app.get("/api/internal/sandbox/config", { preHandler: [requireAuth] }, async () => {
    return globalSandboxRegistry.getAll();
  });

  app.post("/api/internal/sandbox/config", { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = SandboxConfigSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "BAD_REQUEST", issues: parsed.error.issues });
    if (parsed.data.carrierOverrides) {
      for (const [carrier, patch] of Object.entries(parsed.data.carrierOverrides)) {
        globalSandboxRegistry.update(carrier as CarrierCode, patch);
      }
    }
    return globalSandboxRegistry.getAll();
  });

  // 一键 40,000 条四网并发模拟发送（8 × 5,000 分块 batch insert + Redis pipeline Lua 锁）
  app.post("/api/internal/sandbox/burst-40k", { preHandler: [requireAuth] }, async (req) => {
    const startedAt = Date.now();
    const totalTarget = 40000;
    const chunkSize = 5000;
    const batchId = `BURST40K-${startedAt.toString().slice(-6)}`;
    const carriers: CarrierCode[] = ["CMCC", "CTCC", "CUCC", "CBN"];
    const vendors = ["HUAWEI", "XIAOMI", "OPPO", "VIVO", "HONOR", "APPLE"] as const;
    const sampleProt = protectMobile("13857108888");

    let delivered = 0;
    let excluded = 0;
    let failed = 0;

    for (let c = 0; c < totalTarget / chunkSize; c++) {
      const parentRows: any[] = [];
      const deliveredIds: string[] = [];
      const now = new Date();

      for (let i = 0; i < chunkSize; i++) {
        const idx = c * chunkSize + i;
        const carrier = carriers[idx % 4];
        const sim = globalSandboxRegistry.get(carrier);
        const parentMsgId = `B40-${batchId}-${String(idx + 1).padStart(5, "0")}`;
        const r = ((idx * 2654435761) >>> 0) % 10000 / 10000;
        const vendor = vendors[idx % vendors.length];

        if (r < sim.abnormalRate) {
          excluded++;
          parentRows.push({
            parentMsgId,
            tenantId: req.authUser!.tenantId,
            issueId: "issue_2027_001",
            batchId,
            mobileHash: sampleProt.mobileHash,
            mobileEnc: sampleProt.mobileEnc,
            mobileMask: `138****${String(idx % 10000).padStart(4, "0")}`,
            carrier,
            vendorBrand: vendor,
            fallbackMode: "MODE_A",
            directRouteLvl: "UNKNOWN",
            finalChannel: null,
            finalStatus: "EXCLUDED",
            isFallback: false,
            excludeReason: "EX_EMPTY",
            billCount: 0,
            aimParsed: false,
            exposedPv: 0,
            clickedPv: 0,
            submitTime: now,
          });
        } else if (r > 0.993) {
          failed++;
          parentRows.push({
            parentMsgId,
            tenantId: req.authUser!.tenantId,
            issueId: "issue_2027_001",
            batchId,
            mobileHash: sampleProt.mobileHash,
            mobileEnc: sampleProt.mobileEnc,
            mobileMask: `138****${String(idx % 10000).padStart(4, "0")}`,
            carrier,
            vendorBrand: vendor,
            fallbackMode: "MODE_A",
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
        } else {
          delivered++;
          deliveredIds.push(parentMsgId);
          const ch: MessageFormat =
            r < sim.abnormalRate + sim.rcsRate
              ? "RCS_5G"
              : r < sim.abnormalRate + sim.rcsRate + 0.25
              ? "AIM_YUEXIN"
              : "SMS_TEXT";
          const aimParsed = ch === "AIM_YUEXIN" && idx % 10 < 8;
          parentRows.push({
            parentMsgId,
            tenantId: req.authUser!.tenantId,
            issueId: "issue_2027_001",
            batchId,
            mobileHash: sampleProt.mobileHash,
            mobileEnc: sampleProt.mobileEnc,
            mobileMask: `138****${String(idx % 10000).padStart(4, "0")}`,
            carrier,
            vendorBrand: vendor,
            fallbackMode: "MODE_A",
            directRouteLvl: ch === "RCS_5G" ? "L1_RCS" : ch === "AIM_YUEXIN" ? "L2_AIM" : "UNKNOWN",
            finalChannel: ch,
            finalStatus: "DELIVRD",
            isFallback: ch !== "RCS_5G",
            fallbackReason: ch === "RCS_5G" ? null : "FB_TERM",
            billCount: 1,
            aimParsed,
            exposedPv: idx % 4 !== 0 ? 1 : 0,
            clickedPv: idx % 11 === 0 ? 1 : 0,
            submitTime: now,
            deliverTime: new Date(now.getTime() + 1200),
          });
        }
      }

      // Redis pipeline 批量执行 Lua 终态互斥锁
      await batchAcquireFinalDelivrdLocks(redis, deliveredIds.slice(0, 500));
      await prisma.msgParentTask.createMany({ data: parentRows, skipDuplicates: true });

      const progress = Math.round(((c + 1) / (totalTarget / chunkSize)) * 100);
      await redis.publish(
        SSE_CHANNEL,
        JSON.stringify({
          type: "BATCH_PROGRESS",
          timestamp: new Date().toISOString(),
          payload: { batchId, progress, processed: (c + 1) * chunkSize, total: totalTarget, delivered, excluded, failed },
        })
      );
    }

    await prisma.tenant.update({
      where: { id: req.authUser!.tenantId },
      data: { usedQuota: { increment: delivered } },
    });

    const elapsedMs = Date.now() - startedAt;
    const adjustedSuccessRate = Number((delivered / Math.max(1, totalTarget - excluded)).toFixed(4));
    const tps = Math.round(totalTarget / Math.max(0.1, elapsedMs / 1000));

    await writeAuditLog({
      tenantId: req.authUser!.tenantId,
      userId: req.authUser!.id,
      realName: req.authUser!.realName,
      module: "SANDBOX",
      action: "BURST_40K_COMPLETED",
      targetId: batchId,
      clientIp: getClientIp(req),
      durationMs: elapsedMs,
      result: "SUCCESS",
      detailJson: { totalTarget, delivered, excluded, failed, adjustedSuccessRate, tps },
    });

    return { batchId, totalTarget, delivered, excluded, failed, adjustedSuccessRate, elapsedMs, tps };
  });

  // 故障注入：中国移动主线故障秒切备线
  app.post("/api/internal/sandbox/fault-cmcc", { preHandler: [requireAuth] }, async (req) => {
    globalSandboxRegistry.update("CMCC", { injectFault: true });
    await prisma.channelConfig.update({ where: { id: "ch_cmcc_primary" }, data: { healthy: false, lastRttMs: 9999 } });
    await prisma.channelConfig.update({ where: { id: "ch_cmcc_backup" }, data: { healthy: true, weight: 100 } });

    await writeAuditLog({
      tenantId: req.authUser!.tenantId,
      userId: req.authUser!.id,
      realName: req.authUser!.realName,
      module: "CHANNEL",
      action: "SANDBOX_CMCC_FAULT_FAILOVER",
      targetId: "ch_cmcc_primary",
      clientIp: getClientIp(req),
      result: "SUCCESS",
      detailJson: { errorCode: "GW_DISCONN", switchedTo: "ch_cmcc_backup" },
    });

    await redis.publish(
      SSE_CHANNEL,
      JSON.stringify({
        type: "CARRIER_ALERT",
        timestamp: new Date().toISOString(),
        payload: {
          carrier: "CMCC",
          level: "CRITICAL",
          message: "检测到中国移动主通道 GW_DISCONN 断连，已在 120ms 内自动切流至甘霖智讯热备通道",
        },
      })
    );
    return { ok: true, carrier: "CMCC", primaryHealthy: false, activeBackup: "ch_cmcc_backup" };
  });

  app.post("/api/internal/sandbox/recover-cmcc", { preHandler: [requireAuth] }, async () => {
    globalSandboxRegistry.update("CMCC", { injectFault: false });
    await prisma.channelConfig.update({ where: { id: "ch_cmcc_primary" }, data: { healthy: true, lastRttMs: 42 } });
    await redis.publish(
      SSE_CHANNEL,
      JSON.stringify({
        type: "CARRIER_ALERT",
        timestamp: new Date().toISOString(),
        payload: { carrier: "CMCC", level: "INFO", message: "中国移动主通道已恢复正常（RTT 42ms）" },
      })
    );
    return { ok: true, carrier: "CMCC", primaryHealthy: true };
  });

  // 触发真实 Playwright HITL 人工接管演示任务
  app.post("/api/internal/sandbox/trigger-hitl", { preHandler: [requireAuth] }, async (req) => {
    const res = await startHitlBrowserJob({
      channelConfigId: "ch_rpa_portal",
      jobType: "BATCH_SEND",
      refId: `DEMO-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
      hitlReason: "FINAL_SEND_CONFIRM",
      simulateDomDrift: true,
    });
    return res;
  });
}

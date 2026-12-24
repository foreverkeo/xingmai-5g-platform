import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import {
  V1AuthTokenRequestSchema,
  V1ReportQueryRequestSchema,
  V1SendRequestSchema,
  V1StatsExportRequestSchema,
  assertSmsWithin70Chars,
  detectCarrierByPrefix,
} from "@xingmai/shared-types";
import { blindIndexMobile, prisma, protectMobile, sha256Hex } from "@xingmai/database";
import { deliverWebhookWithBackoff } from "@xingmai/dispatch-worker";
import { uploadAssetBuffer } from "@xingmai/browser-agent";
import { DEMO_APP_KEY, DEMO_APP_SECRET, createHmacAuthGuard } from "../../plugins/hmacAuth.js";
import { writeAuditLog, getClientIp } from "../../plugins/auditLogger.js";

export function registerNorthboundV1Routes(app: FastifyInstance, redis: Redis): void {
  const hmacGuard = createHmacAuthGuard(redis);

  // 1. 获取访问令牌
  app.post(
    "/api/v1/auth/token",
    {
      schema: {
        tags: ["Northbound OpenAPI v1"],
        summary: "获取北向 API 访问令牌",
        body: {
          type: "object",
          required: ["appKey", "appSecret"],
          properties: {
            appKey: { type: "string", examples: ["xm_zj_gat_2027"] },
            appSecret: { type: "string", examples: ["xm_secret_2027_pasb"] },
          },
        },
      },
    },
    async (req, reply) => {
      const parsed = V1AuthTokenRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "BAD_REQUEST", issues: parsed.error.issues });
      }
      if (parsed.data.appKey !== DEMO_APP_KEY || parsed.data.appSecret !== DEMO_APP_SECRET) {
        return reply.code(401).send({ error: "INVALID_CREDENTIALS", message: "appKey 或 appSecret 无效" });
      }
      const token = `xm_v1_${crypto.randomBytes(18).toString("hex")}`;
      await redis.set(`token:v1:${token}`, parsed.data.appKey, "EX", 7200);
      return { accessToken: token, expiresIn: 7200, tokenType: "Bearer" };
    }
  );

  // 2. 富媒体素材上传
  app.post(
    "/api/v1/5gmsg/media/upload",
    {
      preHandler: [hmacGuard],
      schema: {
        tags: ["Northbound OpenAPI v1"],
        summary: "上传 5G 消息富媒体素材（HMAC-SHA256 鉴权）",
        security: [{ HmacKey: [] }],
      },
    },
    async (req, reply) => {
      let fileName = `asset-${Date.now()}.png`;
      let contentType = "image/png";
      let buffer: Buffer;

      if (req.isMultipart()) {
        const part = await req.file();
        if (!part) return reply.code(400).send({ error: "FILE_REQUIRED" });
        fileName = part.filename || fileName;
        contentType = part.mimetype || contentType;
        buffer = await part.toBuffer();
      } else {
        const body = (req.body ?? {}) as { fileName?: string; contentType?: string; base64?: string };
        fileName = body.fileName ?? fileName;
        contentType = body.contentType ?? contentType;
        buffer = body.base64 ? Buffer.from(body.base64, "base64") : Buffer.from("XINGMAI_MEDIA_PLACEHOLDER");
      }

      const sha256 = sha256Hex(buffer);
      const uploaded = await uploadAssetBuffer({
        key: `media/${sha256.slice(0, 16)}-${fileName}`,
        body: buffer,
        contentType,
      });

      return {
        tid: `TID_${sha256.slice(0, 12)}`,
        mediaUrl: uploaded.proxyUrl,
        sha256,
        size: buffer.length,
      };
    }
  );

  // 3. 标准 5G 消息融合发送
  app.post(
    "/api/v1/5gmsg/send",
    {
      preHandler: [hmacGuard],
      schema: {
        tags: ["Northbound OpenAPI v1"],
        summary: "提交 5G 消息/三级回落融合发送批次",
        security: [{ HmacKey: [] }],
      },
    },
    async (req, reply) => {
      const parsed = V1SendRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "BAD_REQUEST", issues: parsed.error.issues });
      }
      assertSmsWithin70Chars({ content: parsed.data.smsFallbackText });

      const batchId = `V1-${parsed.data.batchNo}-${Date.now().toString().slice(-6)}`;
      const rows = parsed.data.mobiles.map((mobile, idx) => {
        const p = protectMobile(mobile);
        return {
          parentMsgId: `PM-${batchId}-${idx + 1}`,
          tenantId: "tenant_zj_gat_2027",
          issueId: "issue_2027_001",
          batchId,
          mobileHash: p.mobileHash,
          mobileEnc: p.mobileEnc,
          mobileMask: p.mobileMask,
          carrier: detectCarrierByPrefix(mobile) ?? "CMCC",
          fallbackMode: parsed.data.fallbackMode,
          finalChannel: "RCS_5G" as const,
          finalStatus: "DELIVRD",
          billCount: 1,
          deliverTime: new Date(),
        };
      });
      await prisma.msgParentTask.createMany({ data: rows, skipDuplicates: true });

      await writeAuditLog({
        tenantId: "tenant_zj_gat_2027",
        module: "OPENAPI_V1",
        action: "V1_BATCH_SEND",
        targetId: batchId,
        clientIp: getClientIp(req),
        result: "SUCCESS",
        detailJson: { count: rows.length, fallbackMode: parsed.data.fallbackMode },
      });

      return {
        accepted: true,
        batchId,
        totalCount: rows.length,
        parentMsgIds: rows.slice(0, 10).map((r) => r.parentMsgId),
      };
    }
  );

  // 4. 状态报告查询
  app.post(
    "/api/v1/5gmsg/report/query",
    {
      preHandler: [hmacGuard],
      schema: {
        tags: ["Northbound OpenAPI v1"],
        summary: "查询批次或单号母子单状态报告",
        security: [{ HmacKey: [] }],
      },
    },
    async (req, reply) => {
      const parsed = V1ReportQueryRequestSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: "BAD_REQUEST", issues: parsed.error.issues });
      }
      const where: Record<string, unknown> = { tenantId: "tenant_zj_gat_2027" };
      if (parsed.data.batchId) where.batchId = parsed.data.batchId;
      if (parsed.data.parentMsgId) where.parentMsgId = parsed.data.parentMsgId;
      if (parsed.data.mobile) where.mobileHash = blindIndexMobile(parsed.data.mobile);

      const items = await prisma.msgParentTask.findMany({
        where: where as any,
        take: 100,
        orderBy: { submitTime: "desc" },
        select: {
          parentMsgId: true,
          batchId: true,
          mobileMask: true,
          carrier: true,
          finalChannel: true,
          finalStatus: true,
          isFallback: true,
          billCount: true,
          aimParsed: true,
          exposedPv: true,
          clickedPv: true,
          submitTime: true,
          deliverTime: true,
        },
      });
      return { total: items.length, items };
    }
  );

  // 5. 异步回执回调契约与测试触发
  app.post(
    "/api/v1/5gmsg/callback/test",
    {
      preHandler: [hmacGuard],
      schema: {
        tags: ["Northbound OpenAPI v1"],
        summary: "异步回执回调 {customerCallbackUrl} 退避重试测试端点",
        security: [{ HmacKey: [] }],
      },
    },
    async (req, reply) => {
      const body = (req.body ?? {}) as { callbackUrl?: string; samplePayload?: unknown };
      if (!body.callbackUrl) {
        return reply.code(400).send({ error: "CALLBACK_URL_REQUIRED" });
      }
      const res = await deliverWebhookWithBackoff(
        body.callbackUrl,
        body.samplePayload ?? {
          event: "DELIVERY_REPORT",
          parentMsgId: "PM-2027001-00001",
          finalChannel: "RCS_5G",
          finalStatus: "DELIVRD",
          billCount: 1,
        },
        { maxRetries: 5, baseDelayMs: 50 }
      );
      return res;
    }
  );

  // 6. 统计汇总查询
  app.get(
    "/api/v1/stats/query",
    {
      preHandler: [hmacGuard],
      schema: {
        tags: ["Northbound OpenAPI v1"],
        summary: "查询综合成功率与分渠道统计数据",
        security: [{ HmacKey: [] }],
      },
    },
    async (req) => {
      const q = (req.query ?? {}) as { issueId?: string };
      const where = { tenantId: "tenant_zj_gat_2027", ...(q.issueId ? { issueId: q.issueId } : {}) };
      const [total, delivered, excluded, failed, billed] = await Promise.all([
        prisma.msgParentTask.count({ where }),
        prisma.msgParentTask.count({ where: { ...where, finalStatus: "DELIVRD" } }),
        prisma.msgParentTask.count({ where: { ...where, finalStatus: "EXCLUDED" } }),
        prisma.msgParentTask.count({ where: { ...where, finalStatus: "FAILED" } }),
        prisma.msgParentTask.aggregate({ where, _sum: { billCount: true } }),
      ]);
      const denominator = Math.max(1, total - excluded);
      return {
        total,
        delivered,
        excluded,
        failed,
        validDenominator: total - excluded,
        billCount: billed._sum.billCount ?? 0,
        adjustedSuccessRate: Number((delivered / denominator).toFixed(4)),
      };
    }
  );

  // 7. 异步报表导出申请
  app.post(
    "/api/v1/stats/export",
    {
      preHandler: [hmacGuard],
      schema: {
        tags: ["Northbound OpenAPI v1"],
        summary: "发起融合报表异步导出任务",
        security: [{ HmacKey: [] }],
      },
    },
    async (req, reply) => {
      const parsed = V1StatsExportRequestSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: "BAD_REQUEST", issues: parsed.error.issues });
      }
      const task = await prisma.exportTask.create({
        data: {
          tenantId: "tenant_zj_gat_2027",
          requesterId: "api_v1_client",
          includePlain: parsed.data.includePlain,
          filterJson: { issueId: parsed.data.issueId },
          status: parsed.data.includePlain ? "PENDING_APPROVAL" : "READY",
          expiresAt: new Date(Date.now() + 24 * 3600_000),
        },
      });
      return {
        taskId: task.id,
        status: task.status,
        includePlain: task.includePlain,
        downloadUrl: parsed.data.includePlain ? null : `/api/internal/gov/exports/${task.id}/download`,
      };
    }
  );
}

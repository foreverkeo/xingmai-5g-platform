import crypto from "node:crypto";
import type { Redis } from "ioredis";
import type { FastifyReply, FastifyRequest } from "fastify";
import { sha256Hex } from "@xingmai/database";
import { getClientIp, writeAuditLog } from "./auditLogger.js";

export const DEMO_APP_KEY = process.env.NORTHBOUND_APP_KEY ?? "xm_zj_gat_2027";
export const DEMO_APP_SECRET = process.env.NORTHBOUND_APP_SECRET ?? "xm_secret_2027_pasb";

export function computeHmacSignature(input: {
  secret: string;
  method: string;
  path: string;
  timestamp: string;
  nonce: string;
  rawBody: string;
}): string {
  const bodyHash = sha256Hex(input.rawBody);
  const canonical = [input.method.toUpperCase(), input.path, input.timestamp, input.nonce, bodyHash].join("\n");
  return crypto.createHmac("sha256", input.secret).update(canonical).digest("hex");
}

export function createHmacAuthGuard(redis: Redis) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const appKey = String(req.headers["x-app-key"] ?? "");
    const timestamp = String(req.headers["x-timestamp"] ?? "");
    const nonce = String(req.headers["x-nonce"] ?? "");
    const signature = String(req.headers["x-signature"] ?? "");

    if (!appKey || !timestamp || !nonce || !signature) {
      return reply.code(401).send({
        error: "HMAC_HEADERS_MISSING",
        message: "缺少北向鉴权头：X-App-Key / X-Timestamp / X-Nonce / X-Signature",
      });
    }

    if (appKey !== DEMO_APP_KEY) {
      return reply.code(401).send({ error: "INVALID_APP_KEY", message: "未授权的 X-App-Key" });
    }

    const tsNum = Number(timestamp);
    const nowSec = Math.floor(Date.now() / 1000);
    if (Number.isNaN(tsNum) || Math.abs(nowSec - tsNum) > 300) {
      return reply.code(401).send({ error: "TIMESTAMP_EXPIRED", message: "X-Timestamp 超出 ±300 秒允许窗口" });
    }

    const nonceKey = `nonce:v1:${appKey}:${nonce}`;
    const okNonce = await redis.set(nonceKey, "1", "EX", 300, "NX");
    if (!okNonce) {
      await writeAuditLog({
        tenantId: "tenant_zj_gat_2027",
        module: "OPENAPI_V1",
        action: "NONCE_REPLAY_BLOCKED",
        clientIp: getClientIp(req),
        result: "BLOCKED",
        detailJson: { appKey, nonce, path: req.url },
      });
      return reply.code(401).send({ error: "NONCE_REPLAY", message: "检测到 5 分钟内重复 Nonce 防重放拦截" });
    }

    const pathOnly = req.url.split("?")[0];
    const rawBody = req.rawBody ?? (req.body ? JSON.stringify(req.body) : "");
    const expected = computeHmacSignature({
      secret: DEMO_APP_SECRET,
      method: req.method,
      path: pathOnly,
      timestamp,
      nonce,
      rawBody,
    });

    const sigBuf = Buffer.from(signature, "utf8");
    const expBuf = Buffer.from(expected, "utf8");
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      await writeAuditLog({
        tenantId: "tenant_zj_gat_2027",
        module: "OPENAPI_V1",
        action: "HMAC_SIGNATURE_INVALID",
        clientIp: getClientIp(req),
        result: "BLOCKED",
        detailJson: { appKey, path: pathOnly },
      });
      return reply.code(401).send({ error: "INVALID_SIGNATURE", message: "X-Signature HMAC-SHA256 验签失败" });
    }
  };
}

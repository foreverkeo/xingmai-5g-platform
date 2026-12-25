import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import { GuardrailError, createCoolingQueue, createRedisConnection } from "@xingmai/dispatch-worker";
import { getAssetBuffer } from "@xingmai/browser-agent";
import { ipWhitelistGuard } from "./plugins/ipWhitelist.js";
import { registerSseHub } from "./plugins/sseHub.js";
import { registerAuthRoutes } from "./routes/internal/auth.js";
import { registerGovRoutes } from "./routes/internal/gov.js";
import { registerOpsRoutes } from "./routes/internal/ops.js";
import { registerSandboxRoutes } from "./routes/internal/sandbox.js";
import { registerNorthboundV1Routes } from "./routes/v1/northbound.js";
import { registerZhixunCallbackRoutes } from "./routes/callbacks/zhixun.js";
import { registerHuiwang5gCallbackRoutes } from "./routes/callbacks/huiwang5g.js";

export async function buildApiApp(): Promise<{
  app: FastifyInstance;
  close: () => Promise<void>;
}> {
  const app = Fastify({ logger: false, trustProxy: true });
  const redis = createRedisConnection();
  const coolingQueue = createCoolingQueue(redis);

  // 保存原始 JSON 请求体用于 /api/v1/* HMAC-SHA256 验签
  app.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
    const raw = typeof body === "string" ? body : body.toString("utf8");
    req.rawBody = raw;
    if (!raw) return done(null, {});
    try {
      done(null, JSON.parse(raw));
    } catch (err) {
      done(err as Error, undefined);
    }
  });

  await app.register(cors, {
    origin: true,
    credentials: true,
  });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: 20 * 1024 * 1024 } });

  await app.register(swagger, {
    openapi: {
      openapi: "3.0.3",
      info: {
        title: "星脉 5G 消息融合云通信平台 — 北向标准 OpenAPI",
        description:
          "浙江省公安厅新闻中心《平安时报》5G 消息融合云通信平台对外接口契约（支持 HMAC-SHA256 防重放鉴权、三级智能回落与融合报表）。",
        version: "1.0.0",
      },
      servers: [
        {
          url: process.env.PUBLIC_BASE_URL || "https://xm5g.foreverkeo.com",
          description: "生产环境 (xm5g.foreverkeo.com)",
        },
        { url: "/", description: "当前同源网关" },
        { url: "http://localhost:4000", description: "本地开发服务" },
      ],
      components: {
        securitySchemes: {
          HmacKey: {
            type: "apiKey",
            in: "header",
            name: "X-Signature",
            description: "配合 X-App-Key、X-Timestamp(±300s)、X-Nonce(5分钟防重) 的 HMAC-SHA256 签名",
          },
        },
      },
    },
  });

  await app.register(swaggerUi, {
    routePrefix: "/docs",
    uiConfig: {
      docExpansion: "list",
      deepLinking: true,
    },
  });

  // 全局错误处理器：映射 GuardrailError 到对应 HTTP 状态码
  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof GuardrailError) {
      return reply.code(err.statusCode).send({
        error: err.code,
        guardrail: err.guardrail,
        message: err.message,
      });
    }
    if (err?.validation) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", message: err.message });
    }
    const status = err?.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
    return reply.code(status).send({
      error: "INTERNAL_ERROR",
      message: err?.message ?? "服务器内部错误",
    });
  });

  app.addHook("preHandler", ipWhitelistGuard);

  app.get("/health", async () => ({ status: "ok", service: "xingmai-api-server", timestamp: new Date().toISOString() }));

  // S3/SeaweedFS 对象存储代理（供前端直接渲染 Playwright 截图与 .webm 审计录屏）
  app.get("/api/internal/assets/*", async (req, reply) => {
    const rawKey = (req.params as { "*": string })["*"];
    const key = decodeURIComponent(rawKey);
    try {
      const obj = await getAssetBuffer(key);
      reply.header("Content-Type", obj.contentType).header("Cache-Control", "public, max-age=300");
      return reply.send(obj.body);
    } catch {
      return reply.code(404).send({ error: "ASSET_NOT_FOUND", key });
    }
  });

  const sseHub = registerSseHub(app);
  registerAuthRoutes(app);
  registerGovRoutes(app, redis, coolingQueue);
  registerOpsRoutes(app, redis);
  registerSandboxRoutes(app, redis);
  registerNorthboundV1Routes(app, redis);
  registerZhixunCallbackRoutes(app, redis);
  registerHuiwang5gCallbackRoutes(app, redis);

  await app.ready();

  return {
    app,
    close: async () => {
      await sseHub.close();
      await coolingQueue.close();
      await redis.quit();
      await app.close();
    },
  };
}

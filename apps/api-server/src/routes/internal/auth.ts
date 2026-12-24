import bcrypt from "bcryptjs";
import type { FastifyInstance } from "fastify";
import { LoginRequestSchema } from "@xingmai/shared-types";
import { prisma } from "@xingmai/database";
import { getClientIp, writeAuditLog } from "../../plugins/auditLogger.js";
import { requireAuth, signSessionToken } from "../../plugins/auth2fa.js";

const DEMO_2FA_CODE = process.env.DEMO_2FA_CODE ?? "202700";

function setSessionCookies(reply: any, token: string, role: string) {
  reply.setCookie("xm_session", token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    maxAge: 8 * 3600,
  });
  reply.setCookie("xm_role", role, {
    path: "/",
    httpOnly: false,
    sameSite: "lax",
    maxAge: 8 * 3600,
  });
}

export function registerAuthRoutes(app: FastifyInstance): void {
  app.post("/api/internal/auth/login", async (req, reply) => {
    const parsed = LoginRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "BAD_REQUEST", message: "请填写用户名、密码与 6 位动态验证码", issues: parsed.error.issues });
    }

    const { username, password, totpCode } = parsed.data;
    const user = await prisma.sysUser.findUnique({ where: { username } });
    if (!user || !user.isActive) {
      return reply.code(401).send({ error: "INVALID_CREDENTIALS", message: "账号不存在或已禁用" });
    }

    const okPwd = await bcrypt.compare(password, user.passwordHash);
    if (!okPwd) {
      await writeAuditLog({
        tenantId: user.tenantId,
        userId: user.id,
        realName: user.realName,
        module: "AUTH",
        action: "LOGIN_FAILED_PASSWORD",
        clientIp: getClientIp(req),
        result: "FAILED",
      });
      return reply.code(401).send({ error: "INVALID_CREDENTIALS", message: "用户名或密码错误" });
    }

    if (process.env.DEMO_MODE !== "false" && totpCode !== DEMO_2FA_CODE) {
      await writeAuditLog({
        tenantId: user.tenantId,
        userId: user.id,
        realName: user.realName,
        module: "AUTH",
        action: "LOGIN_FAILED_2FA",
        clientIp: getClientIp(req),
        result: "BLOCKED",
      });
      return reply.code(401).send({ error: "INVALID_2FA", message: `2FA 动态码错误（演示环境动态码：${DEMO_2FA_CODE}）` });
    }

    const authUser = {
      id: user.id,
      tenantId: user.tenantId,
      username: user.username,
      realName: user.realName,
      role: user.role,
      mobileMask: user.mobileMask,
    };
    const token = signSessionToken(authUser);
    setSessionCookies(reply, token, authUser.role);

    await writeAuditLog({
      tenantId: user.tenantId,
      userId: user.id,
      realName: user.realName,
      module: "AUTH",
      action: "LOGIN_SUCCESS",
      clientIp: getClientIp(req),
      userAgent: req.headers["user-agent"],
      result: "SUCCESS",
    });

    return { user: authUser, token };
  });

  // 演示模式专用：SandboxBar 快捷切换 6 类 RBAC 角色
  app.post("/api/internal/auth/quick-switch", async (req, reply) => {
    if (process.env.DEMO_MODE === "false") {
      return reply.code(403).send({ error: "DEMO_MODE_DISABLED" });
    }
    const { username } = (req.body ?? {}) as { username?: string };
    if (!username) return reply.code(400).send({ error: "USERNAME_REQUIRED" });
    const user = await prisma.sysUser.findUnique({ where: { username } });
    if (!user) return reply.code(404).send({ error: "USER_NOT_FOUND" });

    const authUser = {
      id: user.id,
      tenantId: user.tenantId,
      username: user.username,
      realName: user.realName,
      role: user.role,
      mobileMask: user.mobileMask,
    };
    const token = signSessionToken(authUser);
    setSessionCookies(reply, token, authUser.role);

    await writeAuditLog({
      tenantId: user.tenantId,
      userId: user.id,
      realName: user.realName,
      module: "AUTH",
      action: "DEMO_ROLE_SWITCH",
      clientIp: getClientIp(req),
      result: "SUCCESS",
      detailJson: { username: user.username, role: user.role },
    });

    return { user: authUser, token };
  });

  app.post("/api/internal/auth/logout", async (_req, reply) => {
    reply.clearCookie("xm_session", { path: "/" });
    reply.clearCookie("xm_role", { path: "/" });
    return { ok: true };
  });

  app.get("/api/internal/auth/me", { preHandler: [requireAuth] }, async (req) => {
    return { user: req.authUser };
  });
}

import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import { isValidChineseMobile } from "@xingmai/shared-types";
import { decryptAes128Gcm, prisma, protectMobile } from "@xingmai/database";
import { acquireFinalDelivrdLock } from "@xingmai/dispatch-worker";
import {
  ZhixunSmsDriver,
  parseZhixunMo,
  parseZhixunReceipts,
} from "@xingmai/channel-spi";
import { getClientIp, writeAuditLog } from "../../plugins/auditLogger.js";

export const ZHIXUN_CHANNEL_ID = "ch_zhixun_sms_fallback";
export const DEFAULT_ZHIXUN_ENDPOINT = "http://116.62.175.109:9090";

export interface ZhixunCreds {
  appkey: string;
  appcode: string;
  appsecret: string;
  extend?: string;
}

export interface ZhixunRuntimeConfig {
  configured: boolean;
  enabled: boolean;
  source: "db" | "env" | "none";
  endpointUrl: string;
  appkeyMasked: string;
  appcode: string;
  extend: string;
  creds: ZhixunCreds | null;
}

function maskKey(value: string): string {
  const s = value.trim();
  if (!s) return "";
  if (s.length <= 6) return `${s.slice(0, 2)}****`;
  return `${s.slice(0, 3)}****${s.slice(-2)}`;
}

export async function loadZhixunRuntimeConfig(): Promise<ZhixunRuntimeConfig> {
  const row = await prisma.channelConfig.findUnique({ where: { id: ZHIXUN_CHANNEL_ID } });
  let dbCreds: ZhixunCreds | null = null;
  if (row?.credEnc) {
    try {
      const parsed = JSON.parse(decryptAes128Gcm(row.credEnc)) as Partial<ZhixunCreds>;
      if (parsed.appkey || parsed.appcode || parsed.appsecret) {
        dbCreds = {
          appkey: String(parsed.appkey ?? "").trim(),
          appcode: String(parsed.appcode ?? "").trim(),
          appsecret: String(parsed.appsecret ?? "").trim(),
          extend: parsed.extend ? String(parsed.extend).trim() : "",
        };
      }
    } catch {
      dbCreds = null;
    }
  }

  const envKey = (process.env.ZHIXUN_APP_KEY ?? "").trim();
  const envCode = (process.env.ZHIXUN_APP_CODE ?? "").trim();
  const envSecret = (process.env.ZHIXUN_APP_SECRET ?? "").trim();
  const envExtend = (process.env.ZHIXUN_EXTEND ?? "").trim();
  const hasEnv = Boolean(envKey || envCode || envSecret);

  const creds: ZhixunCreds | null = dbCreds
    ? dbCreds
    : hasEnv
    ? { appkey: envKey, appcode: envCode, appsecret: envSecret, extend: envExtend }
    : null;

  const source: "db" | "env" | "none" = dbCreds ? "db" : hasEnv ? "env" : "none";
  const endpointUrl = (row?.endpointUrl || process.env.ZHIXUN_BASE_URL || DEFAULT_ZHIXUN_ENDPOINT).replace(/\/$/, "");
  const enabled = row ? row.enabled : process.env.ZHIXUN_ENABLED === "true";
  const configured = Boolean(creds && creds.appkey && creds.appcode && creds.appsecret);

  return {
    configured,
    enabled,
    source,
    endpointUrl,
    appkeyMasked: maskKey(creds?.appkey ?? ""),
    appcode: creds?.appcode ?? "",
    extend: creds?.extend ?? "",
    creds,
  };
}

export async function createZhixunDriverFromConfig(): Promise<{
  driver: ZhixunSmsDriver;
  config: ZhixunRuntimeConfig;
}> {
  const config = await loadZhixunRuntimeConfig();
  if (!config.configured || !config.creds) {
    const err = new Error("智讯短信通道尚未配置完整的 appkey / appcode / appsecret") as Error & {
      statusCode?: number;
    };
    err.statusCode = 400;
    throw err;
  }

  const driver = new ZhixunSmsDriver({
    driverId: ZHIXUN_CHANNEL_ID,
    endpoint: config.endpointUrl,
    appkey: config.creds.appkey,
    appcode: config.creds.appcode,
    appsecret: config.creds.appsecret,
    extend: config.creds.extend || undefined,
  });

  return { driver, config };
}

export async function processZhixunReports(
  redis: Redis,
  rawBody: unknown,
  opts?: { clientIp?: string; tenantId?: string }
): Promise<{ total: number; matched: number; delivered: number }> {
  const receipts = parseZhixunReceipts(rawBody);
  let matched = 0;
  let delivered = 0;

  for (const rc of receipts) {
    if (!rc.upstreamMsgId) continue;

    const attempt = await prisma.msgChildAttempt.findFirst({
      where: { upstreamMsgId: rc.upstreamMsgId },
      orderBy: { attemptNo: "desc" },
    });
    if (!attempt) continue;
    matched++;

    const deliverMs = Math.max(0, rc.receiptAt.getTime() - attempt.sentAt.getTime());
    await prisma.msgChildAttempt.update({
      where: { id: attempt.id },
      data: {
        sendStatus: rc.sendStatus,
        rawErrCode: rc.rawErrCode,
        stdErrCode: rc.stdErrCode,
        receiptAt: rc.receiptAt,
        deliverMs,
      },
    });

    const parent = await prisma.msgParentTask.findUnique({
      where: { parentMsgId: attempt.parentMsgId },
    });
    if (!parent) continue;

    if (rc.stdErrCode === "DELIVRD") {
      const wonLock = await acquireFinalDelivrdLock(redis, attempt.parentMsgId);
      if (wonLock) {
        await prisma.msgParentTask.update({
          where: { parentMsgId: attempt.parentMsgId },
          data: {
            finalStatus: "DELIVRD",
            finalChannel: "SMS_TEXT",
            billCount: 1,
            deliverTime: rc.receiptAt,
          },
        });
        delivered++;
      }
    } else if (rc.stdErrCode === "EX_ABNORMAL") {
      await prisma.msgParentTask.update({
        where: { parentMsgId: attempt.parentMsgId },
        data: {
          finalStatus: "EXCLUDED",
          billCount: 0,
        },
      });
    } else if (parent.finalStatus === "PENDING") {
      await prisma.msgParentTask.update({
        where: { parentMsgId: attempt.parentMsgId },
        data: {
          finalStatus: "FAILED",
          finalChannel: "SMS_TEXT",
        },
      });
    }
  }

  await writeAuditLog({
    tenantId: opts?.tenantId ?? "tenant_zj_gat_2027",
    module: "CALLBACK_ZHIXUN",
    action: "ZHIXUN_REPORT_RECEIVED",
    clientIp: opts?.clientIp ?? "unknown",
    result: "SUCCESS",
    detailJson: { total: receipts.length, matched, delivered },
  });

  return { total: receipts.length, matched, delivered };
}

export async function processZhixunMo(
  rawBody: unknown,
  tenantId = "tenant_zj_gat_2027",
  opts?: { clientIp?: string }
): Promise<{ total: number; unsubscribed: number }> {
  const messages = parseZhixunMo(rawBody);
  let unsubscribed = 0;

  for (const item of messages) {
    if (!item.isUnsubscribe || !isValidChineseMobile(item.phone)) continue;
    const p = protectMobile(item.phone);
    await prisma.blacklist.upsert({
      where: {
        tenantId_mobileHash_scope: {
          tenantId,
          mobileHash: p.mobileHash,
          scope: "TENANT",
        },
      },
      update: { source: "USER_TD" },
      create: {
        tenantId,
        mobileHash: p.mobileHash,
        scope: "TENANT",
        source: "USER_TD",
      },
    });
    unsubscribed++;
  }

  await writeAuditLog({
    tenantId,
    module: "CALLBACK_ZHIXUN",
    action: "ZHIXUN_MO_RECEIVED",
    clientIp: opts?.clientIp ?? "unknown",
    result: "SUCCESS",
    detailJson: { total: messages.length, unsubscribed },
  });

  return { total: messages.length, unsubscribed };
}

export function registerZhixunCallbackRoutes(app: FastifyInstance, redis: Redis): void {
  // 智讯状态报告推送回调（成功须返回 {"code":"00000"}）
  app.post("/api/callbacks/zhixun/report", async (req) => {
    await processZhixunReports(redis, req.body, { clientIp: getClientIp(req) });
    return { code: "00000" };
  });

  // 智讯上行回复/TD退订推送回调（成功须返回 {"code":"00000"}）
  app.post("/api/callbacks/zhixun/mo", async (req) => {
    await processZhixunMo(req.body, "tenant_zj_gat_2027", { clientIp: getClientIp(req) });
    return { code: "00000" };
  });
}

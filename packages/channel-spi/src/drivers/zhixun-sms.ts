import crypto from "node:crypto";
import {
  normalizeCarrierErrorCode,
  type CarrierCode,
  type MessageFormat,
} from "@xingmai/shared-types";
import type {
  ChannelDriver,
  UnifiedReceipt,
  UnifiedSendBatch,
  UnifiedSendResult,
} from "../types.js";

/**
 * 智讯短信 HTTP 接口规范错误码字典
 */
export const ZHIXUN_ERROR_CODES: Record<string, string> = {
  "00000": "提交成功",
  F0001: "参数appkey未填写",
  F0002: "参数appcode未填写",
  F0003: "参数phone未填写",
  F0004: "参数sign未填写",
  F0005: "参数timestamp未填写",
  F0006: "appkey不存在",
  F0007: "账号已经关闭",
  F0008: "sign检验错误",
  F0009: "账号下没有业务",
  F0010: "业务不存在",
  F0011: "手机号码超过1000个",
  F0012: "timestamp不是数字",
  F0013: "timestamp过期超过5分钟",
  F0014: "请求ip不在白名单内",
  F0015: "余额不足",
  F0016: "手机号码无效",
  F0017: "没有可用的业务",
  F0022: "参数msg未填写",
  F0023: "msg超过了1000个字",
  F0024: "extend不是纯数字",
  F0025: "内容签名未报备/无签名",
  F0039: "参数sms未填写",
  F0040: "参数sms格式不正确",
  F0041: "短信条数超过1000条",
  F0050: "无数据",
  F0100: "未知错误",
};

const UNSUBSCRIBE_REGEX = /^(TD|T|退订|0000|QX|取消)$/i;

export interface ZhixunSmsOptions {
  driverId?: string;
  carrier?: CarrierCode;
  endpoint?: string; // 默认 http://116.62.175.109:9090
  appkey: string;
  appcode: string;
  appsecret: string;
  extend?: string;
  fetchFn?: typeof fetch;
}

export interface ZhixunBalanceResult {
  appkey: string;
  balance: number;
  balanceTime: string;
}

export interface ZhixunMoMessage {
  appkey: string;
  phone: string;
  msg: string;
  extend: string;
  deliverTime: string;
  isUnsubscribe: boolean;
}

export interface ZhixunSameBatchResult {
  accepted: boolean;
  uids: string[];
  results: Array<{ status: string; phone: string; desc: string }>;
}

function parseZhixunDate(raw: unknown): Date {
  if (typeof raw !== "string" || !raw.trim()) return new Date();
  const s = raw.trim();
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)
    ? `${s.replace(" ", "T")}+08:00`
    : s;
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

/**
 * 解析智讯状态报告（推送回调或 /sms/report/v1 自取响应通用）
 */
export function parseZhixunReceipts(
  rawPayload: unknown,
  _defaultCarrier: CarrierCode = "CMCC"
): UnifiedReceipt[] {
  const list = Array.isArray(rawPayload)
    ? rawPayload
    : rawPayload && typeof rawPayload === "object"
    ? [rawPayload]
    : [];

  return list
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item) => {
      const uid = String(item.uid ?? "").trim();
      const phone = item.phone ? String(item.phone).trim() : undefined;
      const status = String(item.status ?? "").trim();
      const desc = String(item.desc ?? "").trim();
      const receiptAt = parseZhixunDate(item.report_time);

      if (status === "0") {
        return {
          upstreamMsgId: uid,
          mobile: phone,
          sendStatus: "DELIVRD" as const,
          deliveredFormat: "SMS_TEXT" as const,
          rawErrCode: desc || "DELIVRD",
          stdErrCode: "DELIVRD" as const,
          receiptAt,
        };
      }

      const rawErrCode = desc || status || "UNDELIV";
      const stdErrCode = normalizeCarrierErrorCode(_defaultCarrier, rawErrCode);
      const isTimeout = /^(TIME_?OUT|EXPIRED|WAIT_TIMEOUT|NET_UNREACHABLE)$/i.test(rawErrCode);
      return {
        upstreamMsgId: uid,
        mobile: phone,
        sendStatus: isTimeout ? ("TIMEOUT" as const) : ("FAILED" as const),
        rawErrCode,
        stdErrCode,
        receiptAt,
      };
    });
}

/**
 * 解析智讯上行回复消息（推送回调或 /sms/mo/v1 自取响应通用）
 */
export function parseZhixunMo(rawPayload: unknown): ZhixunMoMessage[] {
  const list = Array.isArray(rawPayload)
    ? rawPayload
    : rawPayload && typeof rawPayload === "object"
    ? [rawPayload]
    : [];

  return list
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item) => {
      const msg = String(item.msg ?? "");
      return {
        appkey: String(item.appkey ?? ""),
        phone: String(item.phone ?? "").trim(),
        msg,
        extend: String(item.extend ?? ""),
        deliverTime: String(item.deliver_time ?? ""),
        isUnsubscribe: UNSUBSCRIBE_REGEX.test(msg.trim()),
      };
    });
}

function formatZhixunError(code: string, desc?: string): string {
  const text = desc?.trim() || ZHIXUN_ERROR_CODES[code] || "未知错误";
  return `智讯短信提交失败 [${code}]: ${text}`;
}

/**
 * Mode 2: 智讯三网文本短信兜底通道 HTTP API 驱动（严格对齐《短信http接口文档.docx》）
 * - 相同内容群发：POST /sms/batch/v1（单批 <= 1000 号）
 * - 一对一内容群发：POST /sms/distinct/v1（单批 <= 1000 条，逐条返回 uid）
 * - 状态报告自取：POST /sms/report/v1（无数据返回 F0050）
 * - 上行回复自取：POST /sms/mo/v1（无数据返回 F0050）
 * - 查询账户余额：POST /sms/balance/v1
 * - 鉴权签名：MD5(appkey + appsecret + timestamp)（32 位小写十六进制，timestamp 毫秒级 5 分钟内有效）
 */
export class ZhixunSmsDriver implements ChannelDriver {
  readonly driverId: string;
  readonly mode = "AGGREGATOR_API" as const;
  readonly carrier: CarrierCode;
  readonly supportedFormats: MessageFormat[] = ["SMS_TEXT"];

  private readonly endpoint: string;
  private readonly appkey: string;
  private readonly appcode: string;
  private readonly appsecret: string;
  private readonly extend?: string;
  private readonly fetchFn: typeof fetch;

  constructor(opts: ZhixunSmsOptions) {
    this.driverId = opts.driverId ?? "zhixun_sms_http";
    this.carrier = opts.carrier ?? "CMCC";
    this.endpoint = (opts.endpoint ?? "http://116.62.175.109:9090").replace(/\/$/, "");
    this.appkey = opts.appkey;
    this.appcode = opts.appcode;
    this.appsecret = opts.appsecret;
    this.extend = opts.extend;
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  computeSign(timestamp: string): string {
    return crypto
      .createHash("md5")
      .update(`${this.appkey}${this.appsecret}${timestamp}`, "utf8")
      .digest("hex");
  }

  buildAuthPayload(timestamp?: string): {
    appkey: string;
    appcode: string;
    timestamp: string;
    sign: string;
  } {
    const ts = timestamp ?? String(Date.now());
    return {
      appkey: this.appkey,
      appcode: this.appcode,
      timestamp: ts,
      sign: this.computeSign(ts),
    };
  }

  private chunk<T>(items: T[], size = 1000): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
      out.push(items.slice(i, i + size));
    }
    return out;
  }

  private async postJson<T = any>(path: string, body: Record<string, unknown>): Promise<T> {
    const res = await this.fetchFn(`${this.endpoint}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`智讯短信接口 HTTP ${res.status} (${path})`);
    }
    return (await res.json()) as T;
  }

  async sendBatch(batch: UnifiedSendBatch): Promise<UnifiedSendResult> {
    const chunks = this.chunk(batch.items, 1000);
    const msgIdMap: Record<string, string> = {};
    const smsText = batch.smsFallbackText ?? "";
    const extendVal = this.extend ?? "";

    for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
      const chunk = chunks[cIdx];
      const payload = {
        ...this.buildAuthPayload(),
        sms: chunk.map((it) => ({
          phone: it.mobile,
          msg: smsText,
          extend: extendVal,
        })),
      };

      const data = await this.postJson<{
        code?: string;
        desc?: string;
        result?: Array<{ status?: string; phone?: string; desc?: string; uid?: string }>;
      }>("/sms/distinct/v1", payload);

      const code = String(data?.code ?? "");
      if (code !== "00000") {
        throw new Error(formatZhixunError(code || "F0100", data?.desc));
      }

      const results = Array.isArray(data?.result) ? data.result : [];
      if (results.length === 1 && results[0]?.status && results[0].status !== "00000") {
        throw new Error(formatZhixunError(String(results[0].status), results[0].desc));
      }

      const uidsByPhone = new Map<string, string[]>();
      for (const r of results) {
        if (r?.phone && r?.uid) {
          const arr = uidsByPhone.get(r.phone) ?? [];
          arr.push(r.uid);
          uidsByPhone.set(r.phone, arr);
        }
      }

      for (let i = 0; i < chunk.length; i++) {
        const item = chunk[i];
        const indexed = results[i];
        let uid: string | undefined;
        if (indexed?.phone === item.mobile && indexed?.uid) {
          uid = indexed.uid;
        } else {
          const pool = uidsByPhone.get(item.mobile);
          if (pool && pool.length > 0) {
            uid = pool.shift();
          } else {
            uid = indexed?.uid;
          }
        }
        msgIdMap[item.parentMsgId] = uid || `${batch.batchId}-${cIdx + 1}-${i + 1}`;
      }
    }

    return {
      accepted: true,
      batchRef: batch.batchId,
      msgIdMap,
    };
  }

  async sendSameContentBatch(input: {
    phones: string[];
    msg: string;
    uid?: string;
    extend?: string;
  }): Promise<ZhixunSameBatchResult> {
    const chunks = this.chunk(input.phones, 1000);
    const uids: string[] = [];
    const results: Array<{ status: string; phone: string; desc: string }> = [];

    for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
      const chunk = chunks[cIdx];
      const payload: Record<string, unknown> = {
        ...this.buildAuthPayload(),
        phone: chunk.join(","),
        msg: input.msg,
        extend: input.extend ?? this.extend ?? "",
      };
      if (input.uid) {
        payload.uid = chunks.length === 1 ? input.uid : `${input.uid}-${cIdx + 1}`.slice(0, 32);
      }

      const data = await this.postJson<{
        code?: string;
        desc?: string;
        uid?: string;
        result?: Array<{ status?: string; phone?: string; desc?: string }>;
      }>("/sms/batch/v1", payload);

      const code = String(data?.code ?? "");
      if (code !== "00000") {
        throw new Error(formatZhixunError(code || "F0100", data?.desc));
      }

      if (data?.uid) uids.push(String(data.uid));
      if (Array.isArray(data?.result)) {
        for (const r of data.result) {
          results.push({
            status: String(r.status ?? ""),
            phone: String(r.phone ?? ""),
            desc: String(r.desc ?? ""),
          });
        }
      }
    }

    return { accepted: true, uids, results };
  }

  async queryBalance(): Promise<ZhixunBalanceResult> {
    const data = await this.postJson<{
      code?: string;
      desc?: string;
      appkey?: string;
      balance?: string | number;
      balance_time?: string;
    }>("/sms/balance/v1", this.buildAuthPayload());

    if (data?.code && String(data.code) !== "00000") {
      throw new Error(formatZhixunError(String(data.code), data?.desc));
    }

    return {
      appkey: String(data?.appkey ?? this.appkey),
      balance: Number(data?.balance ?? 0),
      balanceTime: String(data?.balance_time ?? ""),
    };
  }

  async pullReports(number = 200): Promise<UnifiedReceipt[]> {
    const clamped = Math.min(1000, Math.max(1, Math.floor(number || 200)));
    const data = await this.postJson<unknown>("/sms/report/v1", {
      ...this.buildAuthPayload(),
      number: clamped,
    });

    if (!Array.isArray(data)) {
      const obj = (data ?? {}) as { code?: string; desc?: string };
      if (obj.code === "F0050") return [];
      throw new Error(formatZhixunError(String(obj.code ?? "F0100"), obj.desc));
    }

    return parseZhixunReceipts(data, this.carrier);
  }

  async pullMo(number = 200): Promise<ZhixunMoMessage[]> {
    const clamped = Math.min(1000, Math.max(1, Math.floor(number || 200)));
    const data = await this.postJson<unknown>("/sms/mo/v1", {
      ...this.buildAuthPayload(),
      number: clamped,
    });

    if (!Array.isArray(data)) {
      const obj = (data ?? {}) as { code?: string; desc?: string };
      if (obj.code === "F0050") return [];
      throw new Error(formatZhixunError(String(obj.code ?? "F0100"), obj.desc));
    }

    return parseZhixunMo(data);
  }

  parseReceipt(rawPayload: unknown): UnifiedReceipt[] {
    return parseZhixunReceipts(rawPayload, this.carrier);
  }

  async pollReceipts(_batchRef: string): Promise<UnifiedReceipt[]> {
    return this.pullReports(200);
  }

  async healthCheck(): Promise<{ healthy: boolean; rttMs: number; detail?: string }> {
    const start = Date.now();
    try {
      const bal = await this.queryBalance();
      return {
        healthy: true,
        rttMs: Date.now() - start,
        detail: `BALANCE_${bal.balance}`,
      };
    } catch (err) {
      return {
        healthy: false,
        rttMs: Date.now() - start,
        detail: err instanceof Error ? err.message : "ZHIXUN_UNREACHABLE",
      };
    }
  }
}

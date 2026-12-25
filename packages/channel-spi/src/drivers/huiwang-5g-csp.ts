import crypto from "node:crypto";
import {
  normalizeCarrierErrorCode,
  type CarrierCode,
  type MessageFormat,
  type StdErrCode,
} from "@xingmai/shared-types";
import type {
  ChannelDriver,
  UnifiedReceipt,
  UnifiedSendBatch,
  UnifiedSendResult,
} from "../types.js";

/**
 * 汇网 5G 消息 CSP HTTP API 状态码字典（对齐 https://www.huiwwl.com/api-doc.html）
 */
export const HUIWANG_5G_ERROR_CODES: Record<number, string> = {
  0: "处理成功",
  1: "帐号名为空",
  2: "帐号名或密码鉴权错误",
  3: "帐号已被锁定",
  4: "此帐号业务未开通",
  5: "帐号余额不足",
  6: "缺少发送号码",
  7: "超过最大发送号码数",
  8: "发送消息内容为空",
  9: "无效的 RCS 模板 ID",
  10: "非法的 IP 地址，提交来源 IP 与帐号绑定 IP 不一致",
  11: "24 小时发送时间段限制",
  12: "定时发送时间错误或超过 15 天",
  13: "请求过于频繁，每次获取数据最小间隔为 30 秒",
  14: "错误的用户扩展码",
  16: "时间戳差异过大，与系统时间误差不得超过 5 分钟",
  18: "帐号未进行实名认证",
  19: "帐号未开放回执状态",
  22: "缺少必填参数",
  23: "用户帐号名重复",
  24: "用户无签名限制",
  25: "签名需要包含【】符",
  50: "缺少模板标题",
  51: "缺少模板内容",
  52: "模板内容不全",
  53: "不支持的模板帧类型",
  54: "不支持的文件类型",
  97: "此链接不支持 GET 请求",
  98: "HTTP Content-Type 错误，请设置 Content-Type: application/json",
  99: "错误的请求 JSON 字符串",
  500: "系统异常",
};

/**
 * 汇网平台回执/拦截错误码汇总（cont_id=1959）
 */
export const HUIWANG_PLATFORM_CODES: Record<string, string> = {
  "UT:0004": "发送失败",
  "UT:0005": "未知号码",
  "UT:0006": "黑名单号码",
  "UT:0009": "地区屏蔽",
  "UT:0010": "二级黑关键字",
  "UT:0011": "通道异常",
  "UT:0012": "通道号错误",
  "UT:0013": "签名错误",
  "UT:0014": "后缀错误",
  "UT:0015": "模板不匹配",
  "UT:0016": "频繁发送",
  "UT:0017": "余额不足",
  "UT:0018": "内容超长",
  "UT:0019": "批次失败",
  "UT:0020": "集团拦截",
  "UT:0021": "参数不符",
  "UT:0022": "24小时限制",
  "UT:0023": "一级黑关键字",
  "UT:0024": "超过日最大发送限制",
  "UT:0026": "黑名单通道失败",
  "UT:0027": "空号失败",
  "UT:0028": "用户黑名单号码",
  "UT:0029": "自定义拓展错误",
  "UT:0030": "发送单价溢出",
  "UT:0031": "CSP引流拦截",
  "UT:0032": "AI风险检测拦截",
  "UT:0033": "无匹配子端口",
};

const UNSUBSCRIBE_REGEX = /^(TD|T|退订|0000|QX|取消)$/i;
const ABNORMAL_UT_CODES = new Set(["UT:0027", "UT:0006", "UT:0028"]);
const TIMEOUT_REGEX = /^(TIME_?OUT|EXPIRED|WAIT_TIMEOUT|NET_UNREACHABLE)$/i;

export interface Huiwang5gCspOptions {
  driverId?: string;
  carrier?: CarrierCode;
  gatewayUrl: string; // 如 http://121.37.9.66:8001/sms
  userName: string;
  password: string;
  signName?: string;
  extcode?: string;
  autoRenew?: boolean;
  fetchFn?: typeof fetch;
}

export interface Huiwang5gButton {
  type: 1 | 2 | 3; // 1-文字回复, 2-打开网址, 3-拨打电话
  name: string;
  value: string;
}

export interface Huiwang5gCardFrame {
  title: string;
  text?: string;
  mediaType?:
    | "image/jpeg"
    | "image/gif"
    | "image/png"
    | "video/mp4"
    | "video/3gp"
    | "audio/mp3"
    | "audio/aac";
  data?: string;
  fileUrl?: string;
  buttons?: Huiwang5gButton[];
}

export interface Huiwang5gCreateTemplateInput {
  name: string;
  signName?: string;
  body: Huiwang5gCardFrame[];
  buttons?: Huiwang5gButton[];
  toSms?: string;
  rcsTitle?: string;
  toRcs?: Array<{ text?: string; mediaType?: string; data?: string; fileUrl?: string }>;
  autoRenew?: boolean;
  onlyFallback?: boolean;
  extcode?: string;
  callData?: string;
}

export interface Huiwang5gTemplateStatusResult {
  templateId: number;
  status: "0" | "1" | "2"; // 0-审核中, 1-审核成功已生效, 2-审核失败
  message: string;
  callData?: string;
}

export interface Huiwang5gUpstreamMessage {
  content: string;
  phone: string;
  receiveTime: string;
  destId?: string;
  msgId?: string;
  callData?: string;
  isUnsubscribe: boolean;
}

function parseHuiwangDate(raw: unknown): Date {
  if (typeof raw !== "string" || !raw.trim()) return new Date();
  const s = raw.trim();
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)
    ? `${s.replace(" ", "T")}+08:00`
    : s;
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

/**
 * 解析汇网模板审核推送回调（#cspPushTemplateStatus）
 */
export function parseHuiwangTemplatePush(rawPayload: unknown): Huiwang5gTemplateStatusResult | null {
  if (!rawPayload || typeof rawPayload !== "object") return null;
  const obj = rawPayload as Record<string, unknown>;
  const templateId = Number(obj.templateId);
  if (!Number.isFinite(templateId) || templateId <= 0) return null;
  const rawStatus = String(obj.status ?? "0").trim();
  const status: "0" | "1" | "2" =
    rawStatus === "1" ? "1" : rawStatus === "2" ? "2" : "0";
  return {
    templateId,
    status,
    message: String(obj.message ?? ""),
    callData: obj.callData !== undefined && obj.callData !== null ? String(obj.callData) : undefined,
  };
}

/**
 * 解析汇网 5G 消息回执（推送 #cspPushReport 或拉取 #cspGetReport 通用）
 */
export function parseHuiwangReports(
  rawPayload: unknown,
  defaultCarrier: CarrierCode = "CMCC"
): UnifiedReceipt[] {
  const list = Array.isArray(rawPayload)
    ? rawPayload
    : rawPayload && typeof rawPayload === "object"
    ? [rawPayload]
    : [];

  return list
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item) => {
      const msgId = String(item.msgId ?? "").trim();
      const phone = item.phone ? String(item.phone).trim() : "";
      const upstreamMsgId = phone ? `${msgId}:${phone}` : msgId;
      const status = String(item.status ?? "").trim();
      const upperStatus = status.toUpperCase();
      const toSmsType = Number(item.toSmsType ?? 0);
      const deliveredFormat: MessageFormat =
        toSmsType === 1 ? "SMS_TEXT" : toSmsType === 2 ? "VMS_VIDEO" : "RCS_5G";
      const receiptAt = parseHuiwangDate(item.receiveTime);

      if (upperStatus === "DELIVRD") {
        return {
          upstreamMsgId,
          mobile: phone || undefined,
          sendStatus: "DELIVRD" as const,
          deliveredFormat,
          rawErrCode: status || "DELIVRD",
          stdErrCode: "DELIVRD" as const,
          receiptAt,
        };
      }

      const rawErrCode = status || "FAILURE";
      let stdErrCode: StdErrCode;
      if (ABNORMAL_UT_CODES.has(upperStatus)) {
        stdErrCode = "EX_ABNORMAL";
      } else {
        stdErrCode = normalizeCarrierErrorCode(defaultCarrier, rawErrCode);
      }

      return {
        upstreamMsgId,
        mobile: phone || undefined,
        sendStatus: TIMEOUT_REGEX.test(rawErrCode) ? ("TIMEOUT" as const) : ("FAILED" as const),
        deliveredFormat,
        rawErrCode,
        stdErrCode,
        receiptAt,
      };
    });
}

/**
 * 解析汇网 5G 消息上行回复（推送 #cspPushUpstream 或拉取 #cspGetUpstream 通用）
 */
export function parseHuiwangUpstream(rawPayload: unknown): Huiwang5gUpstreamMessage[] {
  const list = Array.isArray(rawPayload)
    ? rawPayload
    : rawPayload && typeof rawPayload === "object"
    ? [rawPayload]
    : [];

  return list
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item) => {
      const content = String(item.content ?? "");
      return {
        content,
        phone: String(item.phone ?? "").trim(),
        receiveTime: String(item.receiveTime ?? ""),
        destId: item.destId !== undefined && item.destId !== null ? String(item.destId) : undefined,
        msgId: item.msgId !== undefined && item.msgId !== null ? String(item.msgId) : undefined,
        callData: item.callData !== undefined && item.callData !== null ? String(item.callData) : undefined,
        isUnsubscribe: UNSUBSCRIBE_REGEX.test(content.trim()),
      };
    });
}

/**
 * Route A: 汇网 5G 消息 CSP HTTP API 统一三网驱动
 * 鉴权：sign = MD5(userName + timestamp + MD5(password))（32 位小写，timestamp 13 位毫秒级 ±5 分钟有效）
 */
export class Huiwang5gCspDriver implements ChannelDriver {
  readonly driverId: string;
  readonly mode = "AGGREGATOR_API" as const;
  readonly carrier: CarrierCode;
  readonly supportedFormats: MessageFormat[] = ["RCS_5G", "VMS_VIDEO", "SMS_TEXT"];

  private readonly gatewayUrl: string;
  private readonly userName: string;
  private readonly password: string;
  private readonly signName?: string;
  private readonly extcode?: string;
  private readonly autoRenew: boolean;
  private readonly fetchFn: typeof fetch;

  constructor(opts: Huiwang5gCspOptions) {
    this.driverId = opts.driverId ?? "huiwang_5g_csp";
    this.carrier = opts.carrier ?? "CMCC";
    this.gatewayUrl = opts.gatewayUrl.replace(/\/$/, "");
    this.userName = opts.userName;
    this.password = opts.password;
    this.signName = opts.signName;
    this.extcode = opts.extcode;
    this.autoRenew = Boolean(opts.autoRenew);
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  computeSign(timestamp: number): string {
    const pwdMd5 = crypto.createHash("md5").update(this.password, "utf8").digest("hex");
    return crypto
      .createHash("md5")
      .update(`${this.userName}${timestamp}${pwdMd5}`, "utf8")
      .digest("hex");
  }

  buildAuth(timestamp = Date.now()): { userName: string; timestamp: number; sign: string } {
    return {
      userName: this.userName,
      timestamp,
      sign: this.computeSign(timestamp),
    };
  }

  private chunk<T>(items: T[], size = 10000): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
      out.push(items.slice(i, i + size));
    }
    return out;
  }

  private async postJson<T = any>(path: string, body: Record<string, unknown>): Promise<T> {
    const res = await this.fetchFn(`${this.gatewayUrl}${path}`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json;charset=utf-8",
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`汇网 5G 接口 HTTP ${res.status} (${path})`);
    }
    const data = (await res.json()) as Record<string, unknown>;
    const code = Number(data?.code ?? -1);
    if (code !== 0) {
      const msg = String(data?.message ?? "").trim() || HUIWANG_5G_ERROR_CODES[code] || "未知错误";
      throw new Error(`汇网 5G 接口失败 [${code}]: ${msg}`);
    }
    return data as T;
  }

  async createTemplate(
    input: Huiwang5gCreateTemplateInput
  ): Promise<{ templateId: number; message: string }> {
    const payload: Record<string, unknown> = {
      ...this.buildAuth(),
      name: input.name,
      signName: input.signName ?? this.signName ?? "",
      body: input.body,
      autoRenew: input.autoRenew ?? this.autoRenew,
      ...(input.buttons ? { buttons: input.buttons } : {}),
      ...(input.toSms ? { toSms: input.toSms } : {}),
      ...(input.rcsTitle ? { rcsTitle: input.rcsTitle } : {}),
      ...(input.toRcs ? { toRcs: input.toRcs } : {}),
      ...(input.onlyFallback !== undefined ? { onlyFallback: input.onlyFallback } : {}),
      ...(input.extcode ?? this.extcode ? { extcode: input.extcode ?? this.extcode } : {}),
      ...(input.callData ? { callData: input.callData.slice(0, 64) } : {}),
    };

    const data = await this.postJson<{ templateId?: number | string; message?: string }>(
      "/api/csp/createTemplate",
      payload
    );
    return {
      templateId: Number(data.templateId ?? 0),
      message: String(data.message ?? ""),
    };
  }

  async getTemplateStatus(templateId: number): Promise<Huiwang5gTemplateStatusResult> {
    const data = await this.postJson<{
      status?: string | number;
      message?: string;
      callData?: string;
    }>("/api/csp/getTemplateStatus", {
      ...this.buildAuth(),
      templateId,
    });
    const rawStatus = String(data.status ?? "0").trim();
    const status: "0" | "1" | "2" =
      rawStatus === "1" ? "1" : rawStatus === "2" ? "2" : "0";
    return {
      templateId,
      status,
      message: String(data.message ?? ""),
      callData: data.callData ? String(data.callData) : undefined,
    };
  }

  async sendPlainText(input: {
    content: string;
    phoneList: string[];
    extcode?: string;
    callData?: string;
  }): Promise<{ accepted: boolean; msgIds: string[] }> {
    const chunks = this.chunk(input.phoneList, 10000);
    const msgIds: string[] = [];
    for (const phoneList of chunks) {
      const data = await this.postJson<{ msgId?: number | string }>("/api/csp/sendPlainText", {
        ...this.buildAuth(),
        content: input.content,
        phoneList,
        ...(input.extcode ?? this.extcode ? { extcode: input.extcode ?? this.extcode } : {}),
        ...(input.callData ? { callData: input.callData.slice(0, 64) } : {}),
      });
      if (data.msgId !== undefined && data.msgId !== null) {
        msgIds.push(String(data.msgId));
      }
    }
    return { accepted: true, msgIds };
  }

  async sendMessageMass(input: {
    templateId: number;
    phoneList: string[];
    fallcode?: 0 | 1 | 2;
    params?: Record<string, string>;
    callData?: string;
  }): Promise<{ accepted: boolean; msgIds: string[] }> {
    const chunks = this.chunk(input.phoneList, 10000);
    const msgIds: string[] = [];
    for (const phoneList of chunks) {
      const data = await this.postJson<{ msgId?: number | string }>("/api/csp/sendMessageMass", {
        ...this.buildAuth(),
        templateId: input.templateId,
        phoneList,
        ...(input.fallcode !== undefined ? { fallcode: input.fallcode } : {}),
        ...(input.params ? { params: input.params } : {}),
        ...(input.callData ? { callData: input.callData.slice(0, 64) } : {}),
      });
      if (data.msgId !== undefined && data.msgId !== null) {
        msgIds.push(String(data.msgId));
      }
    }
    return { accepted: true, msgIds };
  }

  async sendBatch(batch: UnifiedSendBatch): Promise<UnifiedSendResult> {
    const rawTplId = (batch.cardPayload as Record<string, unknown> | undefined)?.huiwangTemplateId ?? batch.aimTemplateId;
    const templateId = Number(rawTplId);
    const useTemplate = Number.isFinite(templateId) && templateId > 0;
    const chunks = this.chunk(batch.items, 10000);
    const msgIdMap: Record<string, string> = {};
    const fallcode: 0 | 1 | 2 = batch.vmsTemplateId ? 2 : batch.smsFallbackText ? 1 : 0;

    for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
      const chunk = chunks[cIdx];
      const phoneList = chunk.map((i) => i.mobile);
      const res = useTemplate
        ? await this.sendMessageMass({
            templateId,
            phoneList,
            fallcode,
            callData: batch.batchId.slice(0, 64),
          })
        : await this.sendPlainText({
            content: batch.smsFallbackText ?? "",
            phoneList,
            callData: batch.batchId.slice(0, 64),
          });
      const msgId = res.msgIds[0] ?? `${batch.batchId}-${cIdx + 1}`;
      for (const item of chunk) {
        msgIdMap[item.parentMsgId] = `${msgId}:${item.mobile}`;
      }
    }

    return {
      accepted: true,
      batchRef: batch.batchId,
      msgIdMap,
    };
  }

  async pullReports(limit = 2000): Promise<UnifiedReceipt[]> {
    const clamped = Math.min(10000, Math.max(10, Math.floor(limit || 2000)));
    const data = await this.postJson<{ data?: unknown[] }>("/api/csp/getReport", {
      ...this.buildAuth(),
      limit: clamped,
    });
    return parseHuiwangReports(data.data ?? [], this.carrier);
  }

  async pullUpstream(limit = 2000): Promise<Huiwang5gUpstreamMessage[]> {
    const clamped = Math.min(10000, Math.max(10, Math.floor(limit || 2000)));
    const data = await this.postJson<{ data?: unknown[] }>("/api/csp/getUpstream", {
      ...this.buildAuth(),
      limit: clamped,
    });
    return parseHuiwangUpstream(data.data ?? []);
  }

  async queryBalance(): Promise<{ balance: number }> {
    const data = await this.postJson<{ balance?: number | string }>(
      "/api/csp/getBalance",
      this.buildAuth()
    );
    return { balance: Number(data.balance ?? 0) };
  }

  parseReceipt(rawPayload: unknown): UnifiedReceipt[] {
    return parseHuiwangReports(rawPayload, this.carrier);
  }

  async pollReceipts(_batchRef: string): Promise<UnifiedReceipt[]> {
    return this.pullReports(2000);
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
        detail: err instanceof Error ? err.message : "HUIWANG_UNREACHABLE",
      };
    }
  }
}

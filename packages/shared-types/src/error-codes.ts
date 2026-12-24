import type { CarrierCode, StdErrCode } from "./enums.js";

const DELIVRD_CODES = new Set([
  "DELIVRD",
  "DELIVEREDTOTERMINAL",
  "DELIVEREDTONETWORK",
  "0",
  "0000",
  "OK",
  "SUCCESS",
]);

const EX_ABNORMAL_PATTERNS = [
  /^MB:0066$/i,
  /^INVALID_NUM$/i,
  /^STOP$/i,
  /^TD_USER$/i,
  /^BLACKLIST$/i,
  /^EX_EMPTY$/i,
  /^EX_STOP$/i,
  /^EX_BLACK$/i,
  /^EX_FMT$/i,
  /^MB:0067$/i,
  /^MB:0091$/i,
  /^EMPTY_NUMBER$/i,
  /^USER_CANCELLED$/i,
];

const FB_TERM_PATTERNS = [
  /^SVC1\d{3}$/i,
  /^TERM_NO_RCS$/i,
  /^USER_NOT_REG$/i,
  /^AIM_UNSUPPORTED$/i,
  /^UNPARSED$/i,
  /^NOT_SUPPORT_5G$/i,
  /^CAP_MISS$/i,
  /^FALLBACK_SMS$/i,
];

const FB_NET_PATTERNS = [
  /^TIME_OUT$/i,
  /^TIMEOUT$/i,
  /^EXPIRED$/i,
  /^DELIVERYIMPOSSIBLE$/i,
  /^WAIT_TIMEOUT$/i,
  /^NET_UNREACHABLE$/i,
];

const RT_RETRY_PATTERNS = [
  /^SVC3\d{3}$/i,
  /^SVC4\d{3}$/i,
  /^GW_DISCONN$/i,
  /^FLOW_CTRL$/i,
  /^503$/,
  /^429$/,
  /^502$/,
  /^TMP_BUSY$/i,
];

/**
 * 四网异构错误码归一化字典（对齐工程规范 4.2 节）
 */
export function normalizeCarrierErrorCode(
  _carrier: CarrierCode | string,
  rawErrCode: string
): StdErrCode {
  const code = rawErrCode.trim();
  const upper = code.toUpperCase();

  if (DELIVRD_CODES.has(upper)) {
    return "DELIVRD";
  }
  if (EX_ABNORMAL_PATTERNS.some((re) => re.test(code))) {
    return "EX_ABNORMAL";
  }
  if (RT_RETRY_PATTERNS.some((re) => re.test(code))) {
    return "RT_RETRY";
  }
  if (FB_TERM_PATTERNS.some((re) => re.test(code))) {
    return "FB_TERM";
  }
  if (FB_NET_PATTERNS.some((re) => re.test(code))) {
    return "FB_NET";
  }
  // 默认未知投递失败交由网络超时/回落层处理，避免误剔除正常号码
  return "FB_NET";
}

export const STD_ERR_DESCRIPTIONS: Record<StdErrCode, string> = {
  DELIVRD: "终端/网络已送达（终态锁定，billCount=1）",
  FB_TERM: "终端不支持当前富媒体能力（0延迟回落并更新画像）",
  FB_NET: "网络超时或未在窗口内收到回执（触发下一级回落）",
  EX_ABNORMAL: "非正常状态号（空/停/销/退订/黑名单，立即剔除不回落）",
  RT_RETRY: "通道临时异常/限流（毫秒级切热备通道重试，不盲目回落）",
};

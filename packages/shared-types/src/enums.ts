import { z } from "zod";

export const UserRoleSchema = z.enum([
  "GOV_EDITOR",
  "GOV_REVIEWER",
  "GOV_APPROVER",
  "OPS_ADMIN",
  "SEC_ADMIN",
  "AUDITOR",
]);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const CarrierCodeSchema = z.enum(["CMCC", "CTCC", "CUCC", "CBN"]);
export type CarrierCode = z.infer<typeof CarrierCodeSchema>;

export const DriverModeSchema = z.enum([
  "DIRECT_API",
  "AGGREGATOR_API",
  "MCP_CLIENT",
  "BROWSER_RPA",
]);
export type DriverMode = z.infer<typeof DriverModeSchema>;

export const MessageFormatSchema = z.enum([
  "RCS_5G",
  "AIM_YUEXIN",
  "VMS_VIDEO",
  "SMS_TEXT",
]);
export type MessageFormat = z.infer<typeof MessageFormatSchema>;

export const FallbackModeSchema = z.enum(["MODE_A", "MODE_B", "MODE_C"]);
export type FallbackMode = z.infer<typeof FallbackModeSchema>;

export const UeLevelSchema = z.enum([
  "L1_RCS",
  "L2_AIM",
  "L3_VMS",
  "L4_SMS",
  "UNKNOWN",
]);
export type UeLevel = z.infer<typeof UeLevelSchema>;

export const IssueStatusSchema = z.enum([
  "DRAFT",
  "TEST_VERIFIED",
  "PENDING_REVIEW",
  "PENDING_APPROVAL",
  "COOLING_DOWN",
  "REVOKED",
  "DISPATCHING",
  "COMPLETED",
  "REJECTED",
]);
export type IssueStatus = z.infer<typeof IssueStatusSchema>;

export const StdErrCodeSchema = z.enum([
  "DELIVRD",
  "FB_TERM",
  "FB_NET",
  "EX_ABNORMAL",
  "RT_RETRY",
]);
export type StdErrCode = z.infer<typeof StdErrCodeSchema>;

export const VendorBrandSchema = z.enum([
  "HUAWEI",
  "XIAOMI",
  "OPPO",
  "VIVO",
  "HONOR",
  "APPLE",
  "OTHER",
]);
export type VendorBrand = z.infer<typeof VendorBrandSchema>;

export const CARRIER_LABELS: Record<CarrierCode, string> = {
  CMCC: "中国移动",
  CTCC: "中国电信",
  CUCC: "中国联通",
  CBN: "中国广电 (192)",
};

export const FALLBACK_MODE_LABELS: Record<FallbackMode, string> = {
  MODE_A: "模式 A（日常经济型：5G 60s → 阅信 → 短信）",
  MODE_B: "模式 B（重大宣传型：5G 60s → 阅信 → 视信 → 短信）",
  MODE_C: "模式 C（突发警情型：5G 15s → 短信）",
};

export const FALLBACK_ROUTES: Record<
  FallbackMode,
  Array<{ format: MessageFormat; timeoutSeconds: number }>
> = {
  MODE_A: [
    { format: "RCS_5G", timeoutSeconds: 60 },
    { format: "AIM_YUEXIN", timeoutSeconds: 30 },
    { format: "SMS_TEXT", timeoutSeconds: 0 },
  ],
  MODE_B: [
    { format: "RCS_5G", timeoutSeconds: 60 },
    { format: "AIM_YUEXIN", timeoutSeconds: 30 },
    { format: "VMS_VIDEO", timeoutSeconds: 45 },
    { format: "SMS_TEXT", timeoutSeconds: 0 },
  ],
  MODE_C: [
    { format: "RCS_5G", timeoutSeconds: 15 },
    { format: "SMS_TEXT", timeoutSeconds: 0 },
  ],
};

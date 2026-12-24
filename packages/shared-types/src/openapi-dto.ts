import { z } from "zod";
import {
  CarrierCodeSchema,
  DriverModeSchema,
  FallbackModeSchema,
  IssueStatusSchema,
  MessageFormatSchema,
  StdErrCodeSchema,
  UeLevelSchema,
  UserRoleSchema,
} from "./enums.js";
import { Up24CardPayloadSchema } from "./up24.js";

// --- Auth DTOs ---
export const LoginRequestSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
  totpCode: z.string().length(6, "请输入 6 位动态验证码"),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const AuthUserSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  username: z.string(),
  realName: z.string(),
  role: UserRoleSchema,
  mobileMask: z.string(),
});
export type AuthUser = z.infer<typeof AuthUserSchema>;

// --- Northbound OpenAPI /api/v1/* DTOs ---
export const V1AuthTokenRequestSchema = z.object({
  appKey: z.string().min(1),
  appSecret: z.string().min(1),
});

export const V1SendRequestSchema = z.object({
  batchNo: z.string().min(1).max(64),
  chatbotUri: z.string().min(1),
  fallbackMode: FallbackModeSchema.default("MODE_A"),
  title: z.string().min(1).max(200),
  summary: z.string().min(1).max(1000),
  coverMediaUrl: z.string().min(1),
  targetUrl: z.string().url(),
  smsFallbackText: z.string().min(1).max(70),
  callbackUrl: z.string().url().optional(),
  mobiles: z.array(z.string().regex(/^1[3-9]\d{9}$/)).min(1).max(40000),
});
export type V1SendRequest = z.infer<typeof V1SendRequestSchema>;

export const V1ReportQueryRequestSchema = z.object({
  batchId: z.string().optional(),
  parentMsgId: z.string().optional(),
  mobile: z.string().optional(),
});

export const V1StatsExportRequestSchema = z.object({
  issueId: z.string().optional(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  includePlain: z.boolean().default(false),
});

// --- Internal Gov DTOs ---
export const CreateOrUpdateIssueSchema = z.object({
  issueNo: z.string().min(1).max(32),
  templateType: z.enum(["COMMERCIAL", "TEST"]).default("COMMERCIAL"),
  title: z.string().min(1).max(200),
  summary: z.string().min(1).max(2000),
  coverMediaUrl: z.string().min(1),
  targetUrl: z.string().url("官方原链必须是合法 URL"),
  shortUrl: z.string().optional(),
  cardPayloadJson: Up24CardPayloadSchema.optional(),
  aimTemplateId: z.string().optional(),
  vmsTemplateId: z.string().optional(),
  fallbackMode: FallbackModeSchema.default("MODE_A"),
  smsFallbackText: z.string().min(1).max(200),
  recipientGroupId: z.string().min(1),
  emergencyFastTrack: z.boolean().default(false),
});
export type CreateOrUpdateIssueInput = z.infer<typeof CreateOrUpdateIssueSchema>;

export const IssueApprovalActionSchema = z.object({
  decision: z.enum(["APPROVED", "REJECTED"]),
  comment: z.string().max(500).optional(),
  // 护栏 2：终审必须精确提交 confirmToken 与 expectedTargetCount
  confirmToken: z.string().optional(),
  expectedTargetCount: z.number().int().nonnegative().optional(),
  coolingSeconds: z.number().int().min(0).max(600).optional(),
});

export const PrecheckItemSchema = z.object({
  key: z.enum([
    "url_reachable",
    "domain_whitelist",
    "sensitive_words",
    "up24_bytes",
    "sms_70_chars",
    "annual_quota",
  ]),
  label: z.string(),
  passed: z.boolean(),
  detail: z.string(),
});
export type PrecheckItem = z.infer<typeof PrecheckItemSchema>;

export const PrecheckSnapshotSchema = z.object({
  allPassed: z.boolean(),
  checkedAt: z.string(),
  items: z.array(PrecheckItemSchema),
});
export type PrecheckSnapshot = z.infer<typeof PrecheckSnapshotSchema>;

// --- Sandbox / Ops DTOs ---
export const SandboxConfigSchema = z.object({
  carrierOverrides: z
    .record(
      CarrierCodeSchema,
      z.object({
        successRate: z.number().min(0).max(1),
        rcsRate: z.number().min(0).max(1),
        delayMs: z.number().int().min(0).max(60000),
        injectFault: z.boolean(),
      })
    )
    .optional(),
});
export type SandboxConfig = z.infer<typeof SandboxConfigSchema>;

export const ChannelConfigUpsertSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1),
  carrier: CarrierCodeSchema,
  driverMode: DriverModeSchema,
  supportedFormats: z.array(MessageFormatSchema).min(1),
  endpointUrl: z.string().optional(),
  maxTps: z.number().int().positive().default(5000),
  weight: z.number().int().min(0).max(1000).default(100),
  isBackup: z.boolean().default(false),
  enabled: z.boolean().default(true),
  healthy: z.boolean().default(true),
});

// --- SSE Events ---
export const SseEventTypeSchema = z.enum([
  "ISSUE_COOLING_TICK",
  "BATCH_PROGRESS",
  "CARRIER_ALERT",
  "RPA_HITL_REQUIRED",
  "RPA_JOB_UPDATED",
]);
export type SseEventType = z.infer<typeof SseEventTypeSchema>;

export interface SseEventEnvelope<T = unknown> {
  type: SseEventType;
  timestamp: string;
  payload: T;
}

export interface MsgTraceRecord {
  parentMsgId: string;
  mobileMask: string;
  carrier: z.infer<typeof CarrierCodeSchema>;
  vendorBrand: string | null;
  fallbackMode: z.infer<typeof FallbackModeSchema>;
  directRouteLvl: z.infer<typeof UeLevelSchema>;
  finalChannel: z.infer<typeof MessageFormatSchema> | null;
  finalStatus: string;
  isFallback: boolean;
  excludeReason: string | null;
  billCount: number;
  aimParsed: boolean;
  exposedPv: number;
  clickedPv: number;
  submitTime: string;
  deliverTime: string | null;
  attempts: Array<{
    id: string;
    attemptNo: number;
    channelFormat: z.infer<typeof MessageFormatSchema>;
    driverMode: z.infer<typeof DriverModeSchema>;
    sendStatus: string;
    parseStatus: string | null;
    rawErrCode: string | null;
    stdErrCode: z.infer<typeof StdErrCodeSchema> | null;
    deliverMs: number | null;
    sentAt: string;
    receiptAt: string | null;
  }>;
}

export { IssueStatusSchema, MessageFormatSchema, StdErrCodeSchema, UeLevelSchema };

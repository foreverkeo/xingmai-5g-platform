import crypto from "node:crypto";
import type { Queue } from "bullmq";
import type { Redis } from "ioredis";
import {
  FALLBACK_ROUTES,
  detectCarrierByPrefix,
  isValidChineseMobile,
  normalizeCarrierErrorCode,
  type CarrierCode,
  type FallbackMode,
  type MessageFormat,
  type UeLevel,
} from "@xingmai/shared-types";
import {
  prisma,
  protectMobile,
  type ChannelConfig,
  type DriverMode,
} from "@xingmai/database";
import type { ChannelDriver, UnifiedReceipt } from "@xingmai/channel-spi";
import { acquireFinalDelivrdLock } from "./lua-lock.js";
import { cancelFallbackTimers, fallbackTimerJobId } from "../pipelines/queues.js";

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export interface DispatchItemInput {
  parentMsgId?: string;
  tenantId: string;
  issueId: string;
  batchId: string;
  mobile: string;
  fallbackMode: FallbackMode;
  chatbotUri?: string;
  cardPayload?: unknown;
  aimTemplateId?: string | null;
  vmsTemplateId?: string | null;
  smsFallbackText?: string;
}

export interface ChannelSelector {
  selectPrimary(carrier: CarrierCode, format: MessageFormat): Promise<{ config: ChannelConfig; driver: ChannelDriver }>;
  selectBackup(carrier: CarrierCode, format: MessageFormat, excludeId: string): Promise<{ config: ChannelConfig; driver: ChannelDriver } | null>;
}

/**
 * 依据终端能力画像决定首跳渠道（L2-L4 且距上次探测 <30 天：一步直投）
 */
export function resolveStartStepIndex(
  fallbackMode: FallbackMode,
  profile: { level: UeLevel; lastProbedAt: Date } | null,
  now = new Date()
): { startIndex: number; directRouteLvl: UeLevel } {
  const steps = FALLBACK_ROUTES[fallbackMode];
  if (!profile || profile.level === "UNKNOWN" || profile.level === "L1_RCS") {
    return { startIndex: 0, directRouteLvl: profile?.level ?? "UNKNOWN" };
  }
  const ageMs = now.getTime() - profile.lastProbedAt.getTime();
  if (ageMs >= THIRTY_DAYS_MS) {
    // 满 30 天低频重探，回归 RCS_5G
    return { startIndex: 0, directRouteLvl: "UNKNOWN" };
  }

  const desiredFormat: MessageFormat =
    profile.level === "L2_AIM"
      ? "AIM_YUEXIN"
      : profile.level === "L3_VMS"
      ? "VMS_VIDEO"
      : "SMS_TEXT";

  const idx = steps.findIndex((s) => s.format === desiredFormat);
  if (idx >= 0) {
    return { startIndex: idx, directRouteLvl: profile.level };
  }
  // 当前模式不包含 L3_VMS 时直接落到 SMS_TEXT
  return { startIndex: steps.length - 1, directRouteLvl: profile.level };
}

export function nextLevelAfterRcsFail(fallbackMode: FallbackMode, failedFormat: MessageFormat): UeLevel {
  if (failedFormat === "RCS_5G") {
    return fallbackMode === "MODE_C" ? "L4_SMS" : "L2_AIM";
  }
  if (failedFormat === "AIM_YUEXIN") {
    return fallbackMode === "MODE_B" ? "L3_VMS" : "L4_SMS";
  }
  return "L4_SMS";
}

export class FallbackStateMachine {
  constructor(
    private readonly redis: Redis,
    private readonly fallbackQueue: Queue | null,
    private readonly selector: ChannelSelector
  ) {}

  /**
   * 接收单条母单并执行：清洗 -> 黑名单/死号隔离 -> MNP路由 -> 一步直投/首跳投递
   */
  async submitParentMessage(input: DispatchItemInput): Promise<{
    parentMsgId: string;
    finalStatus: string;
    excludeReason?: string;
    attemptNo?: number;
    firstFormat?: MessageFormat;
    directRouteLvl: UeLevel;
  }> {
    const parentMsgId = input.parentMsgId ?? `PM-${crypto.randomUUID().slice(0, 16).toUpperCase()}`;
    const mobile = input.mobile.trim();

    if (!isValidChineseMobile(mobile)) {
      const p = protectMobile(mobile || "00000000000");
      await prisma.msgParentTask.create({
        data: {
          parentMsgId,
          tenantId: input.tenantId,
          issueId: input.issueId,
          batchId: input.batchId,
          mobileHash: p.mobileHash,
          mobileEnc: p.mobileEnc,
          mobileMask: p.mobileMask,
          carrier: "CMCC",
          fallbackMode: input.fallbackMode,
          directRouteLvl: "UNKNOWN",
          finalStatus: "EXCLUDED",
          excludeReason: "EX_FMT",
          billCount: 0,
        },
      });
      return { parentMsgId, finalStatus: "EXCLUDED", excludeReason: "EX_FMT", directRouteLvl: "UNKNOWN" };
    }

    const protectedNum = protectMobile(mobile);
    const origCarrier = detectCarrierByPrefix(mobile) ?? "CMCC";

    const [blacklistHit, quarantineHit, mnp, profile] = await Promise.all([
      prisma.blacklist.findFirst({
        where: { tenantId: input.tenantId, mobileHash: protectedNum.mobileHash },
      }),
      prisma.deadNumberQuarantine.findUnique({
        where: { mobileHash: protectedNum.mobileHash },
      }),
      prisma.mnpRouting.findUnique({ where: { mobileHash: protectedNum.mobileHash } }),
      prisma.ueCapabilityProfile.findUnique({ where: { mobileHash: protectedNum.mobileHash } }),
    ]);

    const carrier: CarrierCode = mnp ? mnp.targetCarrier : origCarrier;

    if (blacklistHit) {
      await prisma.msgParentTask.create({
        data: {
          parentMsgId,
          tenantId: input.tenantId,
          issueId: input.issueId,
          batchId: input.batchId,
          mobileHash: protectedNum.mobileHash,
          mobileEnc: protectedNum.mobileEnc,
          mobileMask: protectedNum.mobileMask,
          carrier,
          fallbackMode: input.fallbackMode,
          finalStatus: "EXCLUDED",
          excludeReason: "EX_BLACK",
          billCount: 0,
        },
      });
      return { parentMsgId, finalStatus: "EXCLUDED", excludeReason: "EX_BLACK", directRouteLvl: "UNKNOWN" };
    }

    if (quarantineHit && quarantineHit.status === "PAUSED") {
      await prisma.msgParentTask.create({
        data: {
          parentMsgId,
          tenantId: input.tenantId,
          issueId: input.issueId,
          batchId: input.batchId,
          mobileHash: protectedNum.mobileHash,
          mobileEnc: protectedNum.mobileEnc,
          mobileMask: protectedNum.mobileMask,
          carrier,
          fallbackMode: input.fallbackMode,
          finalStatus: "EXCLUDED",
          excludeReason: "EX_EMPTY",
          billCount: 0,
        },
      });
      return { parentMsgId, finalStatus: "EXCLUDED", excludeReason: "EX_EMPTY", directRouteLvl: "UNKNOWN" };
    }

    const { startIndex, directRouteLvl } = resolveStartStepIndex(
      input.fallbackMode,
      profile ? { level: profile.level as UeLevel, lastProbedAt: profile.lastProbedAt } : null
    );
    const steps = FALLBACK_ROUTES[input.fallbackMode];
    const firstStep = steps[startIndex];

    await prisma.msgParentTask.create({
      data: {
        parentMsgId,
        tenantId: input.tenantId,
        issueId: input.issueId,
        batchId: input.batchId,
        mobileHash: protectedNum.mobileHash,
        mobileEnc: protectedNum.mobileEnc,
        mobileMask: protectedNum.mobileMask,
        carrier,
        vendorBrand: profile?.vendorBrand ?? null,
        fallbackMode: input.fallbackMode,
        directRouteLvl,
        finalStatus: "PENDING",
        isFallback: startIndex > 0,
        fallbackReason: startIndex > 0 ? `DIRECT_ROUTE_${directRouteLvl}` : null,
        billCount: 0,
      },
    });

    await this.dispatchAttempt({
      parentMsgId,
      attemptNo: 1,
      stepIndex: startIndex,
      carrier,
      mobile,
      issueId: input.issueId,
      batchId: input.batchId,
      fallbackMode: input.fallbackMode,
      chatbotUri: input.chatbotUri ?? "sip:106805719999@botplatform.rcs.chinamobile.com",
      cardPayload: input.cardPayload,
      aimTemplateId: input.aimTemplateId ?? undefined,
      vmsTemplateId: input.vmsTemplateId ?? undefined,
      smsFallbackText: input.smsFallbackText,
      timeoutSeconds: firstStep.timeoutSeconds,
    });

    return {
      parentMsgId,
      finalStatus: "PENDING",
      attemptNo: 1,
      firstFormat: firstStep.format,
      directRouteLvl,
    };
  }

  private async dispatchAttempt(args: {
    parentMsgId: string;
    attemptNo: number;
    stepIndex: number;
    carrier: CarrierCode;
    mobile: string;
    issueId: string;
    batchId: string;
    fallbackMode: FallbackMode;
    chatbotUri: string;
    cardPayload?: unknown;
    aimTemplateId?: string;
    vmsTemplateId?: string;
    smsFallbackText?: string;
    timeoutSeconds: number;
    forceChannelOverride?: { config: ChannelConfig; driver: ChannelDriver };
  }): Promise<{ upstreamMsgId: string; channelConfigId: string; format: MessageFormat }> {
    const steps = FALLBACK_ROUTES[args.fallbackMode];
    const step = steps[args.stepIndex];
    const selected =
      args.forceChannelOverride ?? (await this.selector.selectPrimary(args.carrier, step.format));

    const sendRes = await selected.driver.sendBatch({
      batchId: args.batchId,
      issueId: args.issueId,
      chatbotUri: args.chatbotUri,
      format: step.format,
      cardPayload: args.cardPayload,
      aimTemplateId: args.aimTemplateId,
      vmsTemplateId: args.vmsTemplateId,
      smsFallbackText: args.smsFallbackText,
      rcsTimeoutSeconds: args.timeoutSeconds,
      items: [{ parentMsgId: args.parentMsgId, mobile: args.mobile }],
    });

    const upstreamMsgId =
      sendRes.msgIdMap[args.parentMsgId] ??
      `UP-${args.parentMsgId}-${args.attemptNo}-${Date.now()}`;

    await prisma.msgChildAttempt.create({
      data: {
        parentMsgId: args.parentMsgId,
        attemptNo: args.attemptNo,
        channelFormat: step.format,
        driverMode: selected.config.driverMode as DriverMode,
        channelConfigId: selected.config.id,
        upstreamMsgId,
        sendStatus: "ACCEPTED",
        parseStatus: step.format === "AIM_YUEXIN" ? "PENDING" : null,
      },
    });

    // 若非兜底最后一级且配置了 BullMQ 超时队列，挂载超时回落延迟任务
    if (this.fallbackQueue && step.timeoutSeconds > 0 && args.stepIndex < steps.length - 1) {
      await this.fallbackQueue.add(
        "fallback-timeout-check",
        {
          parentMsgId: args.parentMsgId,
          upstreamMsgId,
          attemptNo: args.attemptNo,
          channelFormat: step.format,
          mobile: args.mobile,
        },
        {
          jobId: fallbackTimerJobId(args.parentMsgId, args.attemptNo),
          delay: step.timeoutSeconds * 1000,
          removeOnComplete: true,
          removeOnFail: false,
        }
      );
    }

    return { upstreamMsgId, channelConfigId: selected.config.id, format: step.format };
  }

  /**
   * 处理南向异步回执或超时事件：
   * - DELIVRD: 执行 Redis Lua 终态锁，仅首个获锁方置 billCount = 1 并取消后续定时器
   * - EX_ABNORMAL: 立即终止不回落，连续 3 期自动入死号隔离池
   * - RT_RETRY: 毫秒级切至热备通道重试，不盲目回落
   * - FB_TERM / FB_NET: 触发下一级回落并维护终端画像
   */
  async handleReceipt(
    receipt: UnifiedReceipt,
    context?: { mobile?: string; smsFallbackText?: string; isRetryAttempt?: boolean }
  ): Promise<{
    action: "LOCKED_DELIVRD" | "IGNORED_DUPLICATE" | "EXCLUDED" | "FALLBACK_DISPATCHED" | "RETRIED_BACKUP" | "FINAL_FAILED";
    nextFormat?: MessageFormat;
    billCount?: number;
  }> {
    const attempt = await prisma.msgChildAttempt.findFirst({
      where: { upstreamMsgId: receipt.upstreamMsgId },
      orderBy: { attemptNo: "desc" },
    });
    if (!attempt) {
      throw new Error(`未找到子单记录 upstreamMsgId=${receipt.upstreamMsgId}`);
    }

    const parent = await prisma.msgParentTask.findUnique({
      where: { parentMsgId: attempt.parentMsgId },
    });
    if (!parent) {
      throw new Error(`未找到母单记录 parentMsgId=${attempt.parentMsgId}`);
    }

    const stdCode = receipt.stdErrCode ?? normalizeCarrierErrorCode(parent.carrier, receipt.rawErrCode);
    const deliverMs = Math.max(0, receipt.receiptAt.getTime() - attempt.sentAt.getTime());

    await prisma.msgChildAttempt.update({
      where: { id: attempt.id },
      data: {
        sendStatus: receipt.sendStatus,
        parseStatus: receipt.parseStatus ?? attempt.parseStatus,
        rawErrCode: receipt.rawErrCode,
        stdErrCode: stdCode,
        deliverMs,
        receiptAt: receipt.receiptAt,
        parsedAt: receipt.parseStatus === "PARSED" ? receipt.receiptAt : attempt.parsedAt,
      },
    });

    // 1. 送达终态：Redis Lua 终态互斥锁防重计费
    if (stdCode === "DELIVRD") {
      const wonLock = await acquireFinalDelivrdLock(this.redis, parent.parentMsgId);
      if (!wonLock) {
        return { action: "IGNORED_DUPLICATE", billCount: 1 };
      }

      if (this.fallbackQueue) {
        await cancelFallbackTimers(this.fallbackQueue, parent.parentMsgId);
      }

      const deliveredFormat = receipt.deliveredFormat ?? (attempt.channelFormat as MessageFormat);
      await prisma.msgParentTask.update({
        where: { parentMsgId: parent.parentMsgId },
        data: {
          finalStatus: "DELIVRD",
          finalChannel: deliveredFormat,
          vendorBrand: receipt.vendorBrand ?? parent.vendorBrand,
          billCount: 1,
          aimParsed: receipt.parseStatus === "PARSED" ? true : parent.aimParsed,
          aimParsedAt: receipt.parseStatus === "PARSED" ? receipt.receiptAt : parent.aimParsedAt,
          deliverTime: receipt.receiptAt,
        },
      });

      if (deliveredFormat === "RCS_5G") {
        await prisma.ueCapabilityProfile.upsert({
          where: { mobileHash: parent.mobileHash },
          update: {
            level: "L1_RCS",
            vendorBrand: receipt.vendorBrand ?? undefined,
            consecutiveRcsFail: 0,
            lastProbedAt: receipt.receiptAt,
          },
          create: {
            mobileHash: parent.mobileHash,
            level: "L1_RCS",
            vendorBrand: receipt.vendorBrand ?? null,
            consecutiveRcsFail: 0,
            lastProbedAt: receipt.receiptAt,
          },
        });
      }

      return { action: "LOCKED_DELIVRD", billCount: 1 };
    }

    // 如果已有 DELIVRD 终态锁，直接忽略迟到的失败/超时回执
    const existingLock = await this.redis.get(`lock:msg:final:${parent.parentMsgId}`);
    if (existingLock === "DELIVRD") {
      return { action: "IGNORED_DUPLICATE", billCount: 1 };
    }

    // 2. 非正常状态号：立即终止不回落 + 连续 3 期入死号隔离池
    if (stdCode === "EX_ABNORMAL") {
      await prisma.msgParentTask.update({
        where: { parentMsgId: parent.parentMsgId },
        data: {
          finalStatus: "EXCLUDED",
          excludeReason: receipt.rawErrCode === "STOP" ? "EX_STOP" : "EX_EMPTY",
          billCount: 0,
        },
      });

      const prevQ = await prisma.deadNumberQuarantine.findUnique({
        where: { mobileHash: parent.mobileHash },
      });
      const nextFails = (prevQ?.consecutiveFails ?? 0) + 1;
      await prisma.deadNumberQuarantine.upsert({
        where: { mobileHash: parent.mobileHash },
        update: {
          consecutiveFails: nextFails,
          lastErrCode: receipt.rawErrCode,
          status: nextFails >= 3 ? "PAUSED" : "PENDING_REVIEW",
        },
        create: {
          mobileHash: parent.mobileHash,
          mobileMask: parent.mobileMask,
          consecutiveFails: nextFails,
          lastErrCode: receipt.rawErrCode,
          status: nextFails >= 3 ? "PAUSED" : "PENDING_REVIEW",
        },
      });

      return { action: "EXCLUDED", billCount: 0 };
    }

    // 3. 通道临时故障/限流：毫秒级切热备重试，不盲目回落
    if (stdCode === "RT_RETRY" && !context?.isRetryAttempt) {
      const backup = await this.selector.selectBackup(
        parent.carrier,
        attempt.channelFormat as MessageFormat,
        attempt.channelConfigId
      );
      if (backup) {
        const steps = FALLBACK_ROUTES[parent.fallbackMode];
        const stepIdx = Math.max(0, steps.findIndex((s) => s.format === attempt.channelFormat));
        await this.dispatchAttempt({
          parentMsgId: parent.parentMsgId,
          attemptNo: attempt.attemptNo + 1,
          stepIndex: stepIdx,
          carrier: parent.carrier,
          mobile: context?.mobile ?? "13800000000",
          issueId: parent.issueId,
          batchId: parent.batchId,
          fallbackMode: parent.fallbackMode,
          chatbotUri: "sip:106805719999@botplatform.rcs.chinamobile.com",
          smsFallbackText: context?.smsFallbackText,
          timeoutSeconds: steps[stepIdx].timeoutSeconds,
          forceChannelOverride: backup,
        });
        return { action: "RETRIED_BACKUP", nextFormat: attempt.channelFormat as MessageFormat };
      }
    }

    // 4. FB_TERM / FB_NET：推进三级智能回落下一步
    const steps = FALLBACK_ROUTES[parent.fallbackMode];
    const currentStepIdx = steps.findIndex((s) => s.format === attempt.channelFormat);
    const nextStepIdx = currentStepIdx >= 0 ? currentStepIdx + 1 : steps.length;

    if (stdCode === "FB_TERM") {
      const newLevel = nextLevelAfterRcsFail(parent.fallbackMode, attempt.channelFormat as MessageFormat);
      await prisma.ueCapabilityProfile.upsert({
        where: { mobileHash: parent.mobileHash },
        update: {
          level: newLevel,
          vendorBrand: receipt.vendorBrand ?? undefined,
          consecutiveRcsFail: { increment: 1 },
          lastProbedAt: receipt.receiptAt,
        },
        create: {
          mobileHash: parent.mobileHash,
          level: newLevel,
          vendorBrand: receipt.vendorBrand ?? null,
          consecutiveRcsFail: 1,
          lastProbedAt: receipt.receiptAt,
        },
      });
    }

    if (nextStepIdx < steps.length) {
      const nextStep = steps[nextStepIdx];
      await prisma.msgParentTask.update({
        where: { parentMsgId: parent.parentMsgId },
        data: {
          isFallback: true,
          fallbackReason: stdCode,
        },
      });
      await this.dispatchAttempt({
        parentMsgId: parent.parentMsgId,
        attemptNo: attempt.attemptNo + 1,
        stepIndex: nextStepIdx,
        carrier: parent.carrier,
        mobile: context?.mobile ?? "13800000000",
        issueId: parent.issueId,
        batchId: parent.batchId,
        fallbackMode: parent.fallbackMode,
        chatbotUri: "sip:106805719999@botplatform.rcs.chinamobile.com",
        smsFallbackText: context?.smsFallbackText,
        timeoutSeconds: nextStep.timeoutSeconds,
      });
      return { action: "FALLBACK_DISPATCHED", nextFormat: nextStep.format };
    }

    // 5. 全部层级耗尽：最终失败（计入分母，billCount=0）
    await prisma.msgParentTask.update({
      where: { parentMsgId: parent.parentMsgId },
      data: {
        finalStatus: "FAILED",
        finalChannel: attempt.channelFormat as MessageFormat,
        billCount: 0,
      },
    });
    return { action: "FINAL_FAILED", billCount: 0 };
  }

  /**
   * 阅信发送状态与解析/曝光/点击状态解耦更新（借鉴 twise.cn）
   */
  async updateAimEngagement(input: {
    parentMsgId: string;
    parseStatus?: "PARSED" | "UNPARSED";
    exposedDelta?: number;
    clickedDelta?: number;
    vendorBrand?: string;
  }): Promise<void> {
    const now = new Date();
    await prisma.msgParentTask.update({
      where: { parentMsgId: input.parentMsgId },
      data: {
        ...(input.parseStatus === "PARSED" ? { aimParsed: true, aimParsedAt: now } : {}),
        ...(input.exposedDelta ? { exposedPv: { increment: input.exposedDelta } } : {}),
        ...(input.clickedDelta ? { clickedPv: { increment: input.clickedDelta } } : {}),
        ...(input.vendorBrand ? { vendorBrand: input.vendorBrand } : {}),
      },
    });
    if (input.parseStatus) {
      await prisma.msgChildAttempt.updateMany({
        where: { parentMsgId: input.parentMsgId, channelFormat: "AIM_YUEXIN" },
        data: { parseStatus: input.parseStatus, parsedAt: input.parseStatus === "PARSED" ? now : undefined },
      });
    }
  }
}

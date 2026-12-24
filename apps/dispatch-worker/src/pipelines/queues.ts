import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { prisma, IssueStatus } from "@xingmai/database";
import { GuardrailError } from "../guardrails/index.js";

export const COOLING_QUEUE_NAME = "xingmai-issue-cooling";
export const FALLBACK_TIMER_QUEUE_NAME = "xingmai-fallback-timers";
export const SSE_CHANNEL = "xingmai:sse:events";

export function createRedisConnection(url?: string): Redis {
  return new Redis(url ?? process.env.REDIS_URL ?? "redis://127.0.0.1:6379", {
    maxRetriesPerRequest: null,
  });
}

export function createCoolingQueue(connection: Redis): Queue {
  return new Queue(COOLING_QUEUE_NAME, { connection: connection as any });
}

export function createFallbackTimerQueue(connection: Redis): Queue {
  return new Queue(FALLBACK_TIMER_QUEUE_NAME, { connection: connection as any });
}

export function coolingJobId(issueId: string): string {
  return `cool_${issueId}`;
}

export function fallbackTimerJobId(parentMsgId: string, attemptNo: number): string {
  return `fb_timer_${parentMsgId}_${attemptNo}`;
}

/**
 * 护栏 4：终审通过后默认进入 3–5 分钟冷静期（默认 300s；突发警情绿通可设 0s）
 */
export async function scheduleIssueCoolingDown(
  coolingQueue: Queue,
  redis: Redis,
  issueId: string,
  coolingSeconds = 300
): Promise<{ coolingUntil: Date | null; jobId: string | null }> {
  if (coolingSeconds <= 0) {
    await prisma.newsIssue.update({
      where: { id: issueId },
      data: { status: IssueStatus.DISPATCHING, coolingUntil: null },
    });
    await redis.publish(
      SSE_CHANNEL,
      JSON.stringify({
        type: "ISSUE_COOLING_TICK",
        timestamp: new Date().toISOString(),
        payload: { issueId, remainingSeconds: 0, status: "DISPATCHING", fastTrack: true },
      })
    );
    return { coolingUntil: null, jobId: null };
  }

  const coolingUntil = new Date(Date.now() + coolingSeconds * 1000);
  const jobId = coolingJobId(issueId);

  await coolingQueue.add(
    "issue-dispatch-after-cooling",
    { issueId },
    {
      jobId,
      delay: coolingSeconds * 1000,
      removeOnComplete: true,
      removeOnFail: false,
    }
  );

  await prisma.newsIssue.update({
    where: { id: issueId },
    data: {
      status: IssueStatus.COOLING_DOWN,
      coolingUntil,
    },
  });

  await redis.publish(
    SSE_CHANNEL,
    JSON.stringify({
      type: "ISSUE_COOLING_TICK",
      timestamp: new Date().toISOString(),
      payload: { issueId, remainingSeconds: coolingSeconds, status: "COOLING_DOWN", coolingUntil: coolingUntil.toISOString() },
    })
  );

  return { coolingUntil, jobId };
}

/**
 * 冷静期内一键熔断撤回：原子移除 BullMQ 延迟任务并标记 REVOKED
 */
export async function revokeCoolingIssue(
  coolingQueue: Queue,
  redis: Redis,
  issueId: string
): Promise<{ revoked: boolean; removedFromQueue: boolean }> {
  const issue = await prisma.newsIssue.findUnique({ where: { id: issueId } });
  if (!issue) {
    throw new GuardrailError("GUARDRAIL_4_COOLING", "ISSUE_NOT_FOUND", "期次不存在", 404);
  }
  if (issue.status !== IssueStatus.COOLING_DOWN) {
    throw new GuardrailError(
      "GUARDRAIL_4_COOLING",
      "NOT_IN_COOLING_DOWN",
      `当前状态为 ${issue.status}，仅冷静期（COOLING_DOWN）内的期次可一键熔断撤回`,
      409
    );
  }

  const jobId = coolingJobId(issueId);
  let removedFromQueue = false;
  const existing = await coolingQueue.getJob(jobId);
  if (existing) {
    await existing.remove();
    removedFromQueue = true;
  }

  await prisma.newsIssue.update({
    where: { id: issueId },
    data: { status: IssueStatus.REVOKED, coolingUntil: null },
  });

  await redis.publish(
    SSE_CHANNEL,
    JSON.stringify({
      type: "ISSUE_COOLING_TICK",
      timestamp: new Date().toISOString(),
      payload: { issueId, remainingSeconds: 0, status: "REVOKED" },
    })
  );

  return { revoked: true, removedFromQueue };
}

export async function cancelFallbackTimers(
  fallbackQueue: Queue,
  parentMsgId: string,
  maxAttempts = 4
): Promise<number> {
  let cancelled = 0;
  for (let i = 1; i <= maxAttempts; i++) {
    const job = await fallbackQueue.getJob(fallbackTimerJobId(parentMsgId, i));
    if (job) {
      try {
        await job.remove();
        cancelled++;
      } catch {
        // Already active or removed
      }
    }
  }
  return cancelled;
}

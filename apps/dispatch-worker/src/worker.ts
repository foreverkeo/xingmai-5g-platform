import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "bullmq";
import { prisma, IssueStatus } from "@xingmai/database";
import {
  COOLING_QUEUE_NAME,
  FALLBACK_TIMER_QUEUE_NAME,
  SSE_CHANNEL,
  createRedisConnection,
} from "./pipelines/queues.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });

async function startWorkers() {
  const connection = createRedisConnection();
  const publisher = createRedisConnection();

  const coolingWorker = new Worker(
    COOLING_QUEUE_NAME,
    async (job) => {
      const { issueId } = job.data as { issueId: string };
      const issue = await prisma.newsIssue.findUnique({ where: { id: issueId } });
      if (!issue || issue.status !== IssueStatus.COOLING_DOWN) {
        return { skipped: true };
      }
      await prisma.newsIssue.update({
        where: { id: issueId },
        data: { status: IssueStatus.DISPATCHING, coolingUntil: null },
      });
      await publisher.publish(
        SSE_CHANNEL,
        JSON.stringify({
          type: "ISSUE_COOLING_TICK",
          timestamp: new Date().toISOString(),
          payload: { issueId, remainingSeconds: 0, status: "DISPATCHING" },
        })
      );
      return { dispatched: true, issueId };
    },
    { connection: connection as any }
  );

  const fallbackWorker = new Worker(
    FALLBACK_TIMER_QUEUE_NAME,
    async (job) => {
      const { parentMsgId, upstreamMsgId } = job.data as {
        parentMsgId: string;
        upstreamMsgId: string;
      };
      const locked = await publisher.get(`lock:msg:final:${parentMsgId}`);
      if (locked === "DELIVRD") {
        return { ignored: true };
      }
      console.log(`[fallback-timer] Timeout triggered for ${parentMsgId} (${upstreamMsgId})`);
      return { timeoutTriggered: true, parentMsgId };
    },
    { connection: connection as any }
  );

  console.log("[dispatch-worker] Cooling & fallback timer workers started.");

  const shutdown = async () => {
    await coolingWorker.close();
    await fallbackWorker.close();
    await connection.quit();
    await publisher.quit();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

startWorkers().catch((err) => {
  console.error("[dispatch-worker] fatal:", err);
  process.exit(1);
});

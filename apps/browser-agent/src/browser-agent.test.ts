import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@xingmai/database";
import { applyDomHealingDecision, resumeHitlBrowserJob, startHitlBrowserJob } from "./index.js";

describe("Mode 4：Playwright HITL 浏览器自动化与审计录屏闭环", () => {
  let createdJobId = "";

  afterAll(async () => {
    if (createdJobId) {
      await prisma.browserRpaJob.deleteMany({ where: { id: createdJobId } });
    }
    await prisma.$disconnect();
  });

  it("应完成：打开仿真页面 -> 挂起人工接管并截图 -> DOM 自愈候选 -> 人工放行 -> 生成录屏上传 S3", async () => {
    const started = await startHitlBrowserJob({
      channelConfigId: "ch_rpa_portal",
      jobType: "BATCH_SEND",
      refId: "issue_2027_002",
      hitlReason: "FINAL_SEND_CONFIRM",
      simulateDomDrift: true,
    });
    createdJobId = started.jobId;
    expect(started.status).toBe("WAITING_HUMAN_INTERVENTION");
    expect(decodeURIComponent(started.latestSnapUrl)).toContain("rpa/");

    const pendingJob = await prisma.browserRpaJob.findUniqueOrThrow({ where: { id: createdJobId } });
    expect(pendingJob.healingDiffJson).toBeTruthy();
    expect((pendingJob.healingDiffJson as any).newSelector).toBe('[data-testid="final-submit-btn"]');

    const healed = await applyDomHealingDecision(createdJobId, true);
    expect((healed.healingDiffJson as any).status).toBe("APPROVED");

    const finished = await resumeHitlBrowserJob(createdJobId, "APPROVE", "202700");
    expect(finished.status).toBe("COMPLETED");
    expect(finished.videoUrl).toContain(".webm");
  }, 30000);
});

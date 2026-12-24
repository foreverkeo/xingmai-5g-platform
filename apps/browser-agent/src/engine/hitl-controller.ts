import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { Redis } from "ioredis";
import { prisma } from "@xingmai/database";
import { uploadAssetBuffer } from "./s3-storage.js";
import { generateDomHealingSuggestion } from "../healing/dom-healer.js";

const SSE_CHANNEL = "xingmai:sse:events";

function resolveChromeExecutable(): string | undefined {
  const candidates = [
    process.env.CHROME_EXECUTABLE_PATH,
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ].filter((p): p is string => Boolean(p && p.trim()));
  return candidates.find((p) => fs.existsSync(p));
}

export interface ActiveHitlSession {
  jobId: string;
  browser: Browser;
  context: BrowserContext;
  page: Page;
  videoDir: string;
}

const activeSessions = new Map<string, ActiveHitlSession>();

function getPublisher(): Redis {
  return new Redis(process.env.REDIS_URL ?? "redis://127.0.0.1:6379", { maxRetriesPerRequest: 2 });
}

async function publishEvent(type: "RPA_HITL_REQUIRED" | "RPA_JOB_UPDATED", payload: Record<string, unknown>) {
  const pub = getPublisher();
  try {
    await pub.publish(SSE_CHANNEL, JSON.stringify({ type, timestamp: new Date().toISOString(), payload }));
  } finally {
    await pub.quit();
  }
}

/**
 * 构建批次 CSV 文件（供 Mode 4 浏览器自动化批次上传使用）
 */
export function buildBatchCsvPayload(items: Array<{ parentMsgId: string; mobile: string }>): string {
  const lines = ["parentMsgId,mobile"];
  for (const it of items) {
    lines.push(`${it.parentMsgId},${it.mobile}`);
  }
  return lines.join("\n");
}

/**
 * 内置本地仿真外部运营后台 HTML（用于演示与集成测试，绝不触及或绕过任何真实第三方站点验证）
 */
function buildSandboxPortalHtml(jobType: string, refId: string): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>外部运营平台仿真工作台（星脉 Mode 4 HITL 沙箱）</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; margin: 0; background: #0f172a; color: #e2e8f0; padding: 32px; }
    .card { max-width: 720px; margin: 0 auto; background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 28px; }
    .badge { display: inline-block; background: #0d9488; color: #fff; font-size: 12px; padding: 3px 10px; border-radius: 999px; margin-bottom: 12px; }
    h1 { font-size: 20px; margin: 0 0 8px; }
    p { font-size: 13px; color: #94a3b8; line-height: 1.6; }
    .gate { margin-top: 20px; padding: 18px; border-radius: 10px; background: #0f172a; border: 1px solid #f59e0b; }
    .gate h2 { font-size: 15px; color: #fbbf24; margin: 0 0 8px; }
    input { width: 220px; padding: 8px 12px; border-radius: 6px; border: 1px solid #475569; background: #1e293b; color: #fff; font-size: 14px; }
    button { padding: 9px 18px; border-radius: 6px; border: 0; background: #0284c7; color: #fff; font-size: 14px; cursor: pointer; margin-left: 8px; }
    .done { margin-top: 20px; padding: 14px; background: #064e3b; border: 1px solid #10b981; border-radius: 8px; display: none; }
    .meta { margin-top: 16px; display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; font-size: 12px; }
    .meta div { background: #0f172a; padding: 10px; border-radius: 6px; }
  </style>
</head>
<body>
  <div class="card">
    <span class="badge">MODE 4 · PLAYWRIGHT HITL 沙箱演示</span>
    <h1>《平安时报》第三方阅信/报备运营后台（仿真页面）</h1>
    <p>任务类型：<strong>${jobType}</strong> · 关联业务单号：<strong>${refId}</strong></p>
    <div class="meta">
      <div>当前步骤：等待人工确认</div>
      <div>录屏状态：全流程审计录制中</div>
      <div>目标批次：已校验 CSV 摘要</div>
    </div>
    <div class="gate" id="hitl-gate">
      <h2>⚠ 触发安全门禁：人工安全核验 / 二次确认</h2>
      <p>依据星脉安全规范，脚本在遇到安全验证码或最终「确认全量提交」按钮时已自动挂起，等待运维人员在 /ops/browser-console 人工确认并放行。</p>
      <div style="margin-top: 12px;">
        <input id="manual-code" placeholder="输入人工复核口令" />
        <button id="btn-confirm-v2" data-testid="final-submit-btn">确认放行并提交</button>
      </div>
    </div>
    <div class="done" id="done-banner">✓ 人工确认已通过，批次提交完成，审计录屏已归档。</div>
  </div>
  <script>
    document.getElementById('btn-confirm-v2').addEventListener('click', () => {
      document.getElementById('hitl-gate').style.display = 'none';
      document.getElementById('done-banner').style.display = 'block';
    });
  </script>
</body>
</html>`;
}

/**
 * 启动一次 Playwright Mode 4 自动化任务：
 * 打开目标页 -> 写入 CSV -> 识别安全门禁并生成 DOM 自愈候选 -> 截图上传 S3 -> 挂起 WAITING_HUMAN_INTERVENTION
 */
export async function startHitlBrowserJob(input: {
  channelConfigId: string;
  jobType: "CHATBOT_FILING" | "BATCH_SEND" | "RECEIPT_HARVEST";
  refId?: string;
  hitlReason?: "CAPTCHA" | "2FA" | "FINAL_SEND_CONFIRM";
  simulateDomDrift?: boolean;
}): Promise<{ jobId: string; status: string; latestSnapUrl: string }> {
  const job = await prisma.browserRpaJob.create({
    data: {
      channelConfigId: input.channelConfigId,
      jobType: input.jobType,
      refId: input.refId ?? "issue_2027_002",
      status: "RUNNING",
      hitlReason: input.hitlReason ?? "FINAL_SEND_CONFIRM",
    },
  });

  const videoDir = fs.mkdtempSync(path.join(os.tmpdir(), `xingmai-rpa-${job.id}-`));
  const browser = await chromium.launch({
    executablePath: resolveChromeExecutable(),
    headless: process.env.BROWSER_AGENT_HEADLESS !== "false",
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
  });

  const context = await browser.newContext({
    viewport: { width: 1024, height: 640 },
    recordVideo: { dir: videoDir, size: { width: 1024, height: 640 } },
  });
  const page = await context.newPage();

  const html = buildSandboxPortalHtml(input.jobType, input.refId ?? "2027-002");
  await page.setContent(html, { waitUntil: "domcontentloaded" });

  // 演示 DOM 选择器漂移检测并生成自愈建议（绝不自动生效）
  let healingDiffJson: Record<string, unknown> | undefined;
  if (input.simulateDomDrift) {
    const oldSel = "#btn-confirm-submit-legacy";
    const exists = (await page.locator(oldSel).count()) > 0;
    if (!exists) {
      const suggestion = await generateDomHealingSuggestion(page, {
        actionLabel: "最终确认提交按钮",
        oldSelector: oldSel,
        expectedTextHint: "确认放行",
      });
      healingDiffJson = suggestion as unknown as Record<string, unknown>;
    }
  }

  const snapBuffer = await page.screenshot({ type: "png" });
  const snapKey = `rpa/${job.id}-hitl.png`;
  const uploaded = await uploadAssetBuffer({
    key: snapKey,
    body: Buffer.from(snapBuffer),
    contentType: "image/png",
  });

  activeSessions.set(job.id, { jobId: job.id, browser, context, page, videoDir });

  await prisma.browserRpaJob.update({
    where: { id: job.id },
    data: {
      status: "WAITING_HUMAN_INTERVENTION",
      hitlReason: input.hitlReason ?? "FINAL_SEND_CONFIRM",
      latestSnapUrl: uploaded.proxyUrl,
      ...(healingDiffJson ? { healingDiffJson: healingDiffJson as any } : {}),
    },
  });

  await publishEvent("RPA_HITL_REQUIRED", {
    jobId: job.id,
    jobType: input.jobType,
    hitlReason: input.hitlReason ?? "FINAL_SEND_CONFIRM",
    latestSnapUrl: uploaded.proxyUrl,
  });

  return {
    jobId: job.id,
    status: "WAITING_HUMAN_INTERVENTION",
    latestSnapUrl: uploaded.proxyUrl,
  };
}

/**
 * 运维人工接管后放行或中止任务，结束录屏并上传 .webm 至对象存储
 */
export async function resumeHitlBrowserJob(
  jobId: string,
  decision: "APPROVE" | "ABORT",
  verificationCode?: string
): Promise<{ jobId: string; status: string; videoUrl: string | null; latestSnapUrl: string | null }> {
  const session = activeSessions.get(jobId);
  const existing = await prisma.browserRpaJob.findUnique({ where: { id: jobId } });
  if (!existing) {
    throw new Error(`未找到 RPA 任务 ${jobId}`);
  }

  let latestSnapUrl = existing.latestSnapUrl;
  let videoUrl: string | null = existing.videoUrl;
  const finalStatus = decision === "APPROVE" ? "COMPLETED" : "FAILED";

  if (session) {
    try {
      if (decision === "APPROVE") {
        if (verificationCode) {
          await session.page.fill("#manual-code", verificationCode);
        }
        await session.page.click('[data-testid="final-submit-btn"]');
        await session.page.waitForTimeout(300);
        const doneSnap = await session.page.screenshot({ type: "png" });
        const upSnap = await uploadAssetBuffer({
          key: `rpa/${jobId}-done.png`,
          body: Buffer.from(doneSnap),
          contentType: "image/png",
        });
        latestSnapUrl = upSnap.proxyUrl;
      }

      const videoObj = session.page.video();
      await session.context.close();
      await session.browser.close();

      if (videoObj) {
        const videoPath = await videoObj.path();
        if (fs.existsSync(videoPath)) {
          const videoBuf = fs.readFileSync(videoPath);
          const upVideo = await uploadAssetBuffer({
            key: `rpa/${jobId}-audit.webm`,
            body: videoBuf,
            contentType: "video/webm",
          });
          videoUrl = upVideo.proxyUrl;
        }
      }
      fs.rmSync(session.videoDir, { recursive: true, force: true });
    } finally {
      activeSessions.delete(jobId);
    }
  }

  await prisma.browserRpaJob.update({
    where: { id: jobId },
    data: {
      status: finalStatus,
      latestSnapUrl,
      videoUrl,
    },
  });

  await publishEvent("RPA_JOB_UPDATED", {
    jobId,
    status: finalStatus,
    latestSnapUrl,
    videoUrl,
  });

  return { jobId, status: finalStatus, videoUrl, latestSnapUrl };
}

export async function applyDomHealingDecision(jobId: string, approved: boolean) {
  const job = await prisma.browserRpaJob.findUnique({ where: { id: jobId } });
  if (!job || !job.healingDiffJson) {
    throw new Error("当前任务无待审 DOM 自愈建议");
  }
  const diff = job.healingDiffJson as Record<string, unknown>;
  const updated = { ...diff, status: approved ? "APPROVED" : "REJECTED", reviewedAt: new Date().toISOString() };
  return prisma.browserRpaJob.update({
    where: { id: jobId },
    data: { healingDiffJson: updated as any },
  });
}

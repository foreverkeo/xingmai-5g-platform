"use client";

import { useEffect, useState } from "react";
import { Bot, Play, CheckCircle2, XCircle, Sparkles, Video } from "lucide-react";
import { WorkspaceShell } from "@/components/layout/WorkspaceShell";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Input } from "@/components/ui/primitives";
import { apiFetch, cn } from "@/lib/utils";

export default function OpsBrowserConsolePage() {
  const [jobs, setJobs] = useState<any[]>([]);
  const [selected, setSelected] = useState<any | null>(null);
  const [code, setCode] = useState("202700");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function refresh() {
    const list = await apiFetch<any[]>("/api/internal/ops/rpa/jobs");
    setJobs(list);
    if (selected) {
      const updated = list.find((j) => j.id === selected.id);
      if (updated) setSelected(updated);
    } else if (list.length > 0) {
      setSelected(list.find((j) => j.status === "WAITING_HUMAN_INTERVENTION") ?? list[0]);
    }
  }

  useEffect(() => {
    refresh().catch(() => {});
    const es = new EventSource("/api/internal/events/stream");
    es.onmessage = (ev) => {
      try {
        const m = JSON.parse(ev.data);
        if (m.type === "RPA_HITL_REQUIRED" || m.type === "RPA_JOB_UPDATED") {
          refresh().catch(() => {});
        }
      } catch {
        // ignore
      }
    };
    return () => es.close();
  }, []);

  async function triggerDemoJob() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await apiFetch("/api/internal/ops/rpa/jobs/trigger", {
        method: "POST",
        body: JSON.stringify({ jobType: "BATCH_SEND", hitlReason: "FINAL_SEND_CONFIRM", simulateDomDrift: true }),
      });
      await refresh();
      setMsg(`已启动 Playwright Chrome 任务 ${res.jobId.slice(-6)}，遇到安全确认门禁已自动挂起并上传实时截图。`);
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function submitHitl(decision: "APPROVE" | "ABORT") {
    if (!selected) return;
    setBusy(true);
    try {
      const res = await apiFetch(`/api/internal/ops/rpa/jobs/${selected.id}/hitl`, {
        method: "POST",
        body: JSON.stringify({ decision, verificationCode: code }),
      });
      await refresh();
      setMsg(
        decision === "APPROVE"
          ? `人工放行完成！审计录屏已归档：${res.videoUrl ? "可回放 .webm" : "无"}`
          : "任务已人工中止。"
      );
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function submitHeal(approved: boolean) {
    if (!selected) return;
    setBusy(true);
    try {
      await apiFetch(`/api/internal/ops/rpa/jobs/${selected.id}/heal`, {
        method: "POST",
        body: JSON.stringify({ approved }),
      });
      await refresh();
      setMsg(approved ? "AI DOM 自愈选择器经试跑验证已批准生效！" : "已拒绝本次自愈候选建议。");
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <WorkspaceShell
      area="ops"
      title="O3 · Mode 4 浏览器 Agent 实时接管控制台"
      subtitle="Playwright 全程审计录屏 · 遇到验证码或最终提交自动挂起 WAITING_HUMAN_INTERVENTION · AI DOM 自愈人工审核"
    >
      <div className="mb-4 flex items-center justify-between">
        <div className="text-xs text-slate-400">当前共 {jobs.length} 条浏览器自动化任务记录</div>
        <Button id="btn-trigger-rpa" variant="teal" size="sm" onClick={triggerDemoJob} disabled={busy}>
          <Play className="h-3.5 w-3.5" /> 启动 Playwright HITL 演示任务
        </Button>
      </div>

      {msg && (
        <div className="mb-4 rounded-lg border border-teal-700 bg-teal-950/60 px-4 py-2 text-xs text-teal-200">{msg}</div>
      )}

      <div className="grid gap-5 lg:grid-cols-12">
        <Card className="border-slate-800 bg-slate-900 text-slate-100 lg:col-span-4">
          <CardHeader>
            <CardTitle className="text-sm">任务队列</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {jobs.map((j) => (
              <button
                key={j.id}
                type="button"
                onClick={() => setSelected(j)}
                className={cn(
                  "w-full rounded-lg border p-3 text-left text-xs transition-all",
                  selected?.id === j.id
                    ? "border-teal-500 bg-slate-800"
                    : "border-slate-800 bg-slate-950 hover:bg-slate-800/60"
                )}
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono font-bold">{j.id.slice(-8)}</span>
                  <Badge
                    variant={
                      j.status === "COMPLETED"
                        ? "success"
                        : j.status === "WAITING_HUMAN_INTERVENTION"
                        ? "warning"
                        : "destructive"
                    }
                  >
                    {j.status === "WAITING_HUMAN_INTERVENTION" ? "待人工接管" : j.status}
                  </Badge>
                </div>
                <div className="mt-1 text-[11px] text-slate-400">
                  {j.jobType} · 关联 {j.refId}
                </div>
              </button>
            ))}
            {jobs.length === 0 && (
              <div className="py-8 text-center text-xs text-slate-500">
                暂无任务，点击右上角「启动 Playwright HITL 演示任务」体验实时截图与人工接管。
              </div>
            )}
          </CardContent>
        </Card>

        <div className="space-y-4 lg:col-span-8">
          {selected ? (
            <>
              <Card className="border-slate-800 bg-slate-900 text-slate-100">
                <CardHeader>
                  <div className="flex items-center justify-between">
                    <CardTitle className="flex items-center gap-2 text-sm">
                      <Bot className="h-4 w-4 text-teal-400" /> 实时网页截图与 HITL 人工接管工作区
                    </CardTitle>
                    <Badge variant="info">{selected.hitlReason ?? "FINAL_SEND_CONFIRM"}</Badge>
                  </div>
                  <CardDescription className="text-slate-400">任务 ID：{selected.id} · 状态：{selected.status}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  {selected.latestSnapUrl && (
                    <div className="overflow-hidden rounded-lg border border-slate-700 bg-slate-950">
                      <img src={selected.latestSnapUrl} alt="Playwright 实时截图" className="w-full object-contain" />
                    </div>
                  )}

                  {selected.status === "WAITING_HUMAN_INTERVENTION" && (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/60 bg-amber-950/30 p-3">
                      <Input
                        className="max-w-[180px] border-slate-700 bg-slate-950 font-mono text-white"
                        value={code}
                        onChange={(e) => setCode(e.target.value)}
                        placeholder="复核口令/2FA"
                      />
                      <Button id="btn-hitl-approve" variant="teal" size="sm" onClick={() => submitHitl("APPROVE")} disabled={busy}>
                        <CheckCircle2 className="h-3.5 w-3.5" /> 人工核验并确认放行
                      </Button>
                      <Button variant="destructive" size="sm" onClick={() => submitHitl("ABORT")} disabled={busy}>
                        <XCircle className="h-3.5 w-3.5" /> 中止任务
                      </Button>
                    </div>
                  )}

                  {selected.videoUrl && (
                    <div className="space-y-2 border-t border-slate-800 pt-3">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-teal-300">
                        <Video className="h-4 w-4" /> 全流程审计录屏回放（.webm）
                      </div>
                      <video controls src={selected.videoUrl} className="w-full rounded-lg border border-slate-700" />
                    </div>
                  )}
                </CardContent>
              </Card>

              {selected.healingDiffJson && (
                <Card className="border-sky-800 bg-slate-900 text-slate-100">
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-sm text-sky-300">
                      <Sparkles className="h-4 w-4" /> AI DOM 自愈对比审核卡（严禁无人确认盲点生效）
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3 text-xs">
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div className="rounded bg-red-950/50 p-2.5 font-mono text-red-300">
                        old: {selected.healingDiffJson.oldSelector}
                      </div>
                      <div className="rounded bg-emerald-950/50 p-2.5 font-mono text-emerald-300">
                        new: {selected.healingDiffJson.newSelector}
                      </div>
                    </div>
                    <div className="text-slate-400">
                      置信度：{Math.round((selected.healingDiffJson.confidence ?? 0) * 100)}% · {selected.healingDiffJson.reason}
                    </div>
                    <div className="flex items-center gap-2">
                      {selected.healingDiffJson.status === "PENDING_OPS_APPROVAL" ? (
                        <>
                          <Button size="sm" variant="teal" onClick={() => submitHeal(true)} disabled={busy}>
                            试跑验证并生效
                          </Button>
                          <Button size="sm" variant="outline" className="border-slate-700 text-slate-200" onClick={() => submitHeal(false)} disabled={busy}>
                            拒绝建议
                          </Button>
                        </>
                      ) : (
                        <Badge variant={selected.healingDiffJson.status === "APPROVED" ? "success" : "destructive"}>
                          {selected.healingDiffJson.status}
                        </Badge>
                      )}
                    </div>
                  </CardContent>
                </Card>
              )}
            </>
          ) : (
            <Card className="border-slate-800 bg-slate-900 p-12 text-center text-sm text-slate-500">
              请在左侧选择任务或触发新的 HITL 演示任务
            </Card>
          )}
        </div>
      </div>
    </WorkspaceShell>
  );
}

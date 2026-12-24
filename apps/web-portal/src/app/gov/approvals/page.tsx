"use client";

import { useEffect, useState } from "react";
import { ShieldCheck, AlertOctagon, CheckCircle2, XCircle, Clock, Send, Ban } from "lucide-react";
import { WorkspaceShell } from "@/components/layout/WorkspaceShell";
import { PhonePreviewer } from "@/components/phone-preview/PhonePreviewer";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Input } from "@/components/ui/primitives";
import { apiFetch, cn } from "@/lib/utils";

export default function GovApprovalsPage() {
  const [issues, setIssues] = useState<any[]>([]);
  const [user, setUser] = useState<any>(null);
  const [selected, setSelected] = useState<any>(null);
  const [msg, setMsg] = useState<{ text: string; tone: "ok" | "err" } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmToken, setConfirmToken] = useState("");
  const [expectedCount, setExpectedCount] = useState("");
  const [nowMs, setNowMs] = useState(Date.now());

  async function refresh() {
    const [me, list] = await Promise.all([
      apiFetch("/api/internal/auth/me"),
      apiFetch<any[]>("/api/internal/gov/issues"),
    ]);
    setUser(me.user);
    setIssues(list);
    if (selected) {
      const f = list.find((i) => i.id === selected.id);
      if (f) setSelected(f);
    } else if (list.length > 0) {
      setSelected(
        list.find((i) => i.status === "COOLING_DOWN" || i.status === "PENDING_REVIEW" || i.status === "PENDING_APPROVAL") ??
          list[0]
      );
    }
  }

  useEffect(() => {
    refresh().catch(() => {});
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const coolingIssues = issues.filter((i) => i.status === "COOLING_DOWN");

  async function handleReview(decision: "APPROVED" | "REJECTED") {
    if (!selected) return;
    setMsg(null);
    try {
      await apiFetch(`/api/internal/gov/issues/${selected.id}/review`, {
        method: "POST",
        body: JSON.stringify({ decision, comment: decision === "APPROVED" ? "复审内容规范，同意提交终审" : "请修订导读" }),
      });
      await refresh();
      setMsg({ text: `期次 ${selected.issueNo} 复审${decision === "APPROVED" ? "通过，已流转至分管领导终审" : "已驳回"}。`, tone: "ok" });
    } catch (e: any) {
      setMsg({ text: e.message, tone: "err" });
    }
  }

  async function handleApprove() {
    if (!selected) return;
    setMsg(null);
    try {
      const res = await apiFetch(`/api/internal/gov/issues/${selected.id}/approve`, {
        method: "POST",
        body: JSON.stringify({
          decision: "APPROVED",
          confirmToken,
          expectedTargetCount: Number(expectedCount),
          coolingSeconds: 300,
        }),
      });
      setConfirmOpen(false);
      await refresh();
      setMsg({
        text: `终审签发成功（电子签发号 ${res.signCode}）！已进入 5 分钟冷静期，可随时一键紧急熔断撤回。`,
        tone: "ok",
      });
    } catch (e: any) {
      setMsg({ text: e.message, tone: "err" });
    }
  }

  async function handleRevoke(id: string) {
    setMsg(null);
    try {
      await apiFetch(`/api/internal/gov/issues/${id}/revoke`, { method: "POST" });
      await refresh();
      setMsg({ text: "护栏 4 紧急熔断已生效：已从 BullMQ 延迟队列原子移除，状态标记为 REVOKED。", tone: "ok" });
    } catch (e: any) {
      setMsg({ text: e.message, tone: "err" });
    }
  }

  async function handleDispatchNow(id: string) {
    setMsg(null);
    try {
      const stats = await apiFetch(`/api/internal/gov/issues/${id}/dispatch-now`, { method: "POST" });
      await refresh();
      setMsg({
        text: `已完成四网投递与三级回落：送达 ${stats.delivered}/${stats.total}（剔除 ${stats.excluded}），综合成功率 ${(stats.adjustedSuccessRate * 100).toFixed(2)}%！`,
        tone: "ok",
      });
    } catch (e: any) {
      setMsg({ text: e.message, tone: "err" });
    }
  }

  const isEditorSelf = selected && user && selected.editorId === user.id;
  const isReviewerSelf = selected && user && selected.reviewerId === user.id;

  return (
    <WorkspaceShell
      area="gov"
      title="G2 · 三审三校互斥签发与冷静期熔断"
      subtitle="护栏 2（强摘要口令）· 护栏 3（编发/复审/终审三人互斥）· 护栏 4（3–5 分钟冷静期一键紧急撤回）"
    >
      {/* 顶部冷静期实时倒计时横幅 */}
      {coolingIssues.map((ci) => {
        const remainSec = ci.coolingUntil
          ? Math.max(0, Math.round((new Date(ci.coolingUntil).getTime() - nowMs) / 1000))
          : 0;
        const mm = String(Math.floor(remainSec / 60)).padStart(2, "0");
        const ss = String(remainSec % 60).padStart(2, "0");
        return (
          <div
            key={ci.id}
            className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-red-400 bg-red-50 px-5 py-3.5 shadow-sm"
          >
            <div className="flex items-center gap-3">
              <Clock className="h-6 w-6 animate-pulse text-red-600" />
              <div>
                <div className="text-sm font-bold text-red-900">
                  冷静期保护中：{ci.issueNo} · 距离全量自动投递剩余{" "}
                  <span className="font-mono text-lg">{mm}:{ss}</span>
                </div>
                <div className="text-xs text-red-700">{ci.title}（覆盖 {ci.targetCount} 人）</div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => handleDispatchNow(ci.id)}>
                <Send className="h-3.5 w-3.5" /> 跳过冷静期立即模拟下发
              </Button>
              <Button variant="destructive" size="sm" onClick={() => handleRevoke(ci.id)}>
                <Ban className="h-3.5 w-3.5" /> 一键紧急熔断撤回
              </Button>
            </div>
          </div>
        );
      })}

      {msg && (
        <div
          className={cn(
            "mb-4 rounded-lg border px-4 py-2.5 text-xs font-medium",
            msg.tone === "ok" ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-red-200 bg-red-50 text-red-700"
          )}
        >
          {msg.text}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-7">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">期次审批队列</CardTitle>
              <CardDescription>点击任意期次查看只读手机四态渲染与审批流转轨迹</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {issues.map((iss) => (
                <button
                  key={iss.id}
                  type="button"
                  onClick={() => setSelected(iss)}
                  className={cn(
                    "flex w-full items-center justify-between rounded-lg border p-3 text-left transition-all",
                    selected?.id === iss.id ? "border-gov-navy bg-sky-50/70" : "bg-white hover:bg-slate-50"
                  )}
                >
                  <div className="min-w-0 pr-3">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-bold text-gov-navy">{iss.issueNo}</span>
                      <span className="truncate text-sm font-medium">{iss.title}</span>
                    </div>
                    <div className="mt-1 text-[11px] text-slate-500">
                      编发：{iss.editorName} · 复审：{iss.reviewerName ?? "待审"} · 终审：{iss.approverName ?? "待签"}
                    </div>
                  </div>
                  <Badge
                    variant={
                      iss.status === "COMPLETED"
                        ? "success"
                        : iss.status === "COOLING_DOWN" || iss.status === "REVOKED" || iss.status === "REJECTED"
                        ? "destructive"
                        : "info"
                    }
                  >
                    {iss.status}
                  </Badge>
                </button>
              ))}
            </CardContent>
          </Card>

          {selected && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-sm">
                  <ShieldCheck className="h-4 w-4 text-gov-navy" /> 审核动作与互斥校验：{selected.issueNo}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="rounded-lg bg-slate-50 p-3 text-xs leading-relaxed text-slate-700">
                  <div><strong>目标人数：</strong>{selected.targetCount.toLocaleString()} 人</div>
                  <div><strong>回落策略：</strong>{selected.fallbackMode}</div>
                  <div><strong>兜底短信：</strong>{selected.smsFallbackText}</div>
                  <div><strong>官方原链：</strong>{selected.targetUrl}</div>
                </div>

                {selected.status === "PENDING_REVIEW" && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      id="btn-review-approve"
                      onClick={() => handleReview("APPROVED")}
                      disabled={isEditorSelf || user?.role === "AUDITOR"}
                    >
                      <CheckCircle2 className="h-4 w-4" /> 复审通过
                    </Button>
                    <Button
                      variant="outline"
                      onClick={() => handleReview("REJECTED")}
                      disabled={isEditorSelf || user?.role === "AUDITOR"}
                    >
                      <XCircle className="h-4 w-4" /> 驳回
                    </Button>
                    {isEditorSelf && (
                      <span className="text-xs font-medium text-amber-700">
                        护栏 3 互斥锁定：您是本期编发人，禁止复审本人提交内容
                      </span>
                    )}
                  </div>
                )}

                {selected.status === "PENDING_APPROVAL" && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      id="btn-open-final-approve"
                      variant="destructive"
                      disabled={isEditorSelf || isReviewerSelf || user?.role === "AUDITOR"}
                      onClick={() => {
                        setConfirmToken("");
                        setExpectedCount("");
                        setConfirmOpen(true);
                      }}
                    >
                      <AlertOctagon className="h-4 w-4" /> 触发终审强摘要签发弹窗
                    </Button>
                    {(isEditorSelf || isReviewerSelf) && (
                      <span className="text-xs font-medium text-amber-700">
                        护栏 3 互斥锁定：终审人不得与编发人或处室复审人为同一账号
                      </span>
                    )}
                  </div>
                )}

                {/* 审批记录 */}
                {selected.approvals?.length > 0 && (
                  <div className="space-y-1.5 border-t pt-3">
                    <div className="text-xs font-semibold text-slate-600">电子签发轨迹</div>
                    {selected.approvals.map((a: any) => (
                      <div key={a.id} className="flex items-center justify-between rounded bg-slate-50 px-3 py-1.5 text-xs">
                        <span>
                          <strong>{a.stage}</strong> · {a.operatorName} · {a.comment}
                        </span>
                        <span className="font-mono text-[11px] text-slate-500">{a.signCode}</span>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          )}
        </div>

        <div className="lg:col-span-5">
          {selected && (
            <PhonePreviewer
              compact
              title={selected.title}
              summary={selected.summary}
              coverMediaUrl={selected.coverMediaUrl}
              smsFallbackText={selected.smsFallbackText}
              targetUrl={selected.targetUrl}
              shortUrl={selected.shortUrl}
            />
          )}
        </div>
      </div>

      {/* 护栏 2：红边强摘要确认弹窗 */}
      {confirmOpen && selected && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-xl border-2 border-red-500 bg-white p-6 shadow-2xl">
            <div className="flex items-center gap-2 text-red-700">
              <AlertOctagon className="h-6 w-6" />
              <h3 className="text-lg font-bold">高危操作二次核验（护栏 2）</h3>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-slate-600">
              您即将签发期次 <strong>{selected.issueNo}</strong>（预计覆盖{" "}
              <strong>{selected.targetCount}</strong> 人）。签发后将进入 5 分钟冷静期。
            </p>
            <div className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium">
                  请输入复核口令：<code className="font-mono text-red-700">确认签发{selected.issueNo}</code>
                </label>
                <Input
                  id="modal-confirm-token"
                  value={confirmToken}
                  onChange={(e) => setConfirmToken(e.target.value)}
                  placeholder={`确认签发${selected.issueNo}`}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium">
                  请精确输入预计覆盖人数：<code className="font-mono text-red-700">{selected.targetCount}</code>
                </label>
                <Input
                  id="modal-expected-count"
                  type="number"
                  value={expectedCount}
                  onChange={(e) => setExpectedCount(e.target.value)}
                  placeholder={String(selected.targetCount)}
                />
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <Button variant="outline" onClick={() => setConfirmOpen(false)}>
                取消
              </Button>
              <Button id="modal-confirm-submit" variant="destructive" onClick={handleApprove}>
                确认签发并进入冷静期
              </Button>
            </div>
          </div>
        </div>
      )}
    </WorkspaceShell>
  );
}

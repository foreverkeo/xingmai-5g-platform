"use client";

import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Copy, Sparkles, Send, Lock, CheckCircle2, ShieldAlert } from "lucide-react";
import { calculateSmsLength, FALLBACK_MODE_LABELS, type FallbackMode, type PrecheckSnapshot } from "@xingmai/shared-types";
import { WorkspaceShell } from "@/components/layout/WorkspaceShell";
import { PhonePreviewer } from "@/components/phone-preview/PhonePreviewer";
import { PrecheckBar } from "@/components/precheck-bar/PrecheckBar";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Textarea } from "@/components/ui/primitives";
import { apiFetch, cn } from "@/lib/utils";

const ComposeSchema = z.object({
  title: z.string().min(1, "标题不能为空").max(200),
  summary: z.string().min(1, "导读不能为空").max(2000),
  coverMediaUrl: z.string().min(1),
  targetUrl: z.string().url("请输入合法 URL"),
  shortUrl: z.string().optional(),
  fallbackMode: z.enum(["MODE_A", "MODE_B", "MODE_C"]),
  smsFallbackText: z.string().min(1, "兜底短信不能为空"),
  recipientGroupId: z.string().min(1),
  emergencyFastTrack: z.boolean().default(false),
});

type ComposeValues = z.infer<typeof ComposeSchema>;

export default function GovComposePage() {
  const [issues, setIssues] = useState<any[]>([]);
  const [groups, setGroups] = useState<any[]>([]);
  const [activeIssue, setActiveIssue] = useState<any | null>(null);
  const [precheck, setPrecheck] = useState<PrecheckSnapshot | null>(null);
  const [msg, setMsg] = useState<{ text: string; tone: "ok" | "err" } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const form = useForm<ComposeValues>({
    resolver: zodResolver(ComposeSchema),
    defaultValues: {
      title: "",
      summary: "",
      coverMediaUrl: "/images/pasb-cover-02.svg",
      targetUrl: "https://pasb.gat.zj.gov.cn/2027/002",
      shortUrl: "https://pasb.gat.zj.gov.cn/s/002",
      fallbackMode: "MODE_A",
      smsFallbackText: "【浙江省公安厅新闻中心】平安时报002期：春运指南https://pasb.gat.zj.gov.cn/s/002",
      recipientGroupId: "grp_prod_all_2027",
      emergencyFastTrack: false,
    },
  });

  const watched = form.watch();
  const smsCalc = calculateSmsLength({
    signature: "【浙江省公安厅新闻中心】",
    content: watched.smsFallbackText || "",
    shortUrl: watched.shortUrl || "",
  });

  function loadIssueIntoForm(issue: any) {
    setActiveIssue(issue);
    setPrecheck(issue.precheckJson as PrecheckSnapshot);
    form.reset({
      title: issue.title,
      summary: issue.summary,
      coverMediaUrl: issue.coverMediaUrl,
      targetUrl: issue.targetUrl,
      shortUrl: issue.shortUrl ?? "",
      fallbackMode: issue.fallbackMode as FallbackMode,
      smsFallbackText: issue.smsFallbackText,
      recipientGroupId: issue.recipientGroupId,
      emergencyFastTrack: Boolean(issue.emergencyFastTrack),
    });
  }

  async function refresh() {
    const [iss, grp] = await Promise.all([
      apiFetch<any[]>("/api/internal/gov/issues"),
      apiFetch<any[]>("/api/internal/gov/recipient-groups"),
    ]);
    setIssues(iss);
    setGroups(grp);
    const pick = iss.find((i) => i.status === "DRAFT" || i.status === "TEST_VERIFIED") ?? iss[0];
    if (pick && !activeIssue) {
      loadIssueIntoForm(pick);
    } else if (activeIssue) {
      const updated = iss.find((i) => i.id === activeIssue.id);
      if (updated) loadIssueIntoForm(updated);
    }
  }

  useEffect(() => {
    refresh().catch(() => {});
  }, []);

  async function handleClone() {
    setBusy("clone");
    setMsg(null);
    try {
      const created = await apiFetch("/api/internal/gov/issues/clone", { method: "POST" });
      await refresh();
      loadIssueIntoForm(created);
      setMsg({ text: `已一键克隆生成新期次 ${created.issueNo}！`, tone: "ok" });
    } catch (e: any) {
      setMsg({ text: e.message, tone: "err" });
    } finally {
      setBusy(null);
    }
  }

  async function handleSaveAndPrecheck(values?: ComposeValues) {
    if (!activeIssue) return;
    setBusy("save");
    setMsg(null);
    try {
      const payload = values ?? form.getValues();
      const updated = await apiFetch(`/api/internal/gov/issues/${activeIssue.id}`, {
        method: "PUT",
        body: JSON.stringify(payload),
      });
      setActiveIssue(updated);
      setPrecheck(updated.precheckJson);
      setMsg({ text: "草稿已保存并完成 6 项自动体检。", tone: "ok" });
    } catch (e: any) {
      setMsg({ text: e.message, tone: "err" });
    } finally {
      setBusy(null);
    }
  }

  async function handleAiAdapt() {
    setBusy("ai");
    try {
      const res = await apiFetch("/api/internal/gov/issues/ai-adapt", {
        method: "POST",
        body: JSON.stringify({
          issueNo: activeIssue?.issueNo,
          title: form.getValues("title"),
          summary: form.getValues("summary"),
          targetUrl: form.getValues("targetUrl"),
        }),
      });
      form.setValue("shortUrl", res.shortUrl);
      form.setValue("smsFallbackText", res.smsFallbackText);
      setMsg({ text: `AI 版式适配完成：已压缩官方短链并生成 ${res.smsLength} 字兜底短信（≤70字合规）。`, tone: "ok" });
    } catch (e: any) {
      setMsg({ text: e.message, tone: "err" });
    } finally {
      setBusy(null);
    }
  }

  async function handleTestSend() {
    if (!activeIssue) return;
    setBusy("test");
    setMsg(null);
    try {
      await apiFetch(`/api/internal/gov/issues/${activeIssue.id}`, {
        method: "PUT",
        body: JSON.stringify(form.getValues()),
      });
      const res = await apiFetch(`/api/internal/gov/issues/${activeIssue.id}/test-send`, { method: "POST" });
      loadIssueIntoForm(res.issue);
      setMsg({ text: `护栏 1 已解锁：已向 ${res.testSentCount} 个四网内部测试白名单号码完成真机核验发送！`, tone: "ok" });
    } catch (e: any) {
      setMsg({ text: e.message, tone: "err" });
    } finally {
      setBusy(null);
    }
  }

  async function handleSubmitReview() {
    if (!activeIssue) return;
    setBusy("submit");
    setMsg(null);
    try {
      const updated = await apiFetch(`/api/internal/gov/issues/${activeIssue.id}/submit`, { method: "POST" });
      loadIssueIntoForm(updated);
      await refresh();
      setMsg({ text: `期次 ${updated.issueNo} 已提交处室复审！请切换「陈处长(复审)」前往「三审三校」审核。`, tone: "ok" });
    } catch (e: any) {
      setMsg({ text: e.message, tone: "err" });
    } finally {
      setBusy(null);
    }
  }

  const testUnlocked = Boolean(activeIssue?.testVerifiedAt);

  return (
    <div className="flex min-h-screen flex-col">
      <WorkspaceShell
        area="gov"
        title="G1 · 三步极简编发工作台"
        subtitle="《平安时报》5G 消息 / 5G 阅信 / 视频短信 / 传统短信一体化协同编发（内置七道防误操作护栏）"
      >
        <div className="grid gap-6 lg:grid-cols-12">
          {/* 左侧 60% 编发表单 */}
          <div className="space-y-4 lg:col-span-7">
            {/* Step 1: 一键克隆递增期号 */}
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
                <div>
                  <CardTitle className="text-sm">Step 1 · 选择或一键克隆期次</CardTitle>
                  <CardDescription>自动递增期号、沿用官方认证菜单与模板</CardDescription>
                </div>
                <Button id="btn-clone-issue" onClick={handleClone} disabled={busy !== null} size="sm">
                  <Copy className="h-3.5 w-3.5" /> 一键克隆递增期号
                </Button>
              </CardHeader>
              <CardContent className="flex flex-wrap items-center gap-2">
                {issues.slice(0, 6).map((iss) => (
                  <button
                    key={iss.id}
                    type="button"
                    onClick={() => loadIssueIntoForm(iss)}
                    className={cn(
                      "rounded-lg border px-3 py-1.5 text-xs transition-all",
                      activeIssue?.id === iss.id
                        ? "border-gov-navy bg-gov-navy text-white"
                        : "bg-white hover:bg-slate-50"
                    )}
                  >
                    <span className="font-semibold">{iss.issueNo}</span>
                    <span className="ml-1.5 opacity-80">{iss.status}</span>
                  </button>
                ))}
              </CardContent>
            </Card>

            {/* Step 2: 三要素与回落策略 */}
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
                <div>
                  <CardTitle className="text-sm">Step 2 · 三要素编辑、回落模式与 70 字硬锁</CardTitle>
                  <CardDescription>当前编辑期次：{activeIssue?.issueNo ?? "未选择"}</CardDescription>
                </div>
                <Button variant="outline" size="sm" onClick={handleAiAdapt} disabled={busy !== null}>
                  <Sparkles className="h-3.5 w-3.5 text-amber-600" /> AI 版式适配
                </Button>
              </CardHeader>
              <CardContent>
                <form onSubmit={form.handleSubmit(handleSaveAndPrecheck)} className="space-y-3.5">
                  <div>
                    <label className="mb-1 block text-xs font-medium">主标题</label>
                    <Input {...form.register("title")} placeholder="平安时报 2027年第X期 | ..." />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium">本期导读</label>
                    <Textarea {...form.register("summary")} rows={3} />
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-medium">封面图素材</label>
                      <select
                        className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                        {...form.register("coverMediaUrl")}
                      >
                        <option value="/images/pasb-cover-01.svg">冬季反诈守护行动海报</option>
                        <option value="/images/pasb-cover-02.svg">春运交通安全出行海报</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium">全量目标发布组</label>
                      <select
                        className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                        {...form.register("recipientGroupId")}
                      >
                        {groups.filter((g) => !g.isTest).map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name} ({g.totalCnt} 人)
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-medium">官方电子报原链（须命中白名单）</label>
                      <Input {...form.register("targetUrl")} />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium">压缩短链</label>
                      <Input {...form.register("shortUrl")} />
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-medium">三级智能回落模式</label>
                    <div className="grid gap-2 sm:grid-cols-3">
                      {(["MODE_A", "MODE_B", "MODE_C"] as FallbackMode[]).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => form.setValue("fallbackMode", m)}
                          className={cn(
                            "rounded-lg border p-2.5 text-left text-[11px] transition-all",
                            watched.fallbackMode === m
                              ? "border-gov-navy bg-sky-50 text-gov-navy ring-1 ring-gov-navy"
                              : "bg-white text-slate-600 hover:bg-slate-50"
                          )}
                        >
                          <div className="font-bold">{m}</div>
                          <div className="mt-0.5 leading-snug">{FALLBACK_MODE_LABELS[m].split("：")[1]}</div>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="mb-1 flex items-center justify-between text-xs">
                      <label className="font-medium">传统兜底短信（含签名与短链硬锁 ≤70 字）</label>
                      <span
                        className={cn(
                          "font-mono font-semibold",
                          smsCalc.valid ? "text-emerald-700" : "text-red-600"
                        )}
                      >
                        {smsCalc.length} / 70 字（{smsCalc.valid ? `余 ${smsCalc.remaining} 字` : `超 ${Math.abs(smsCalc.remaining)} 字`}）
                      </span>
                    </div>
                    <Textarea {...form.register("smsFallbackText")} rows={2} />
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                      <div
                        className={cn("h-full transition-all", smsCalc.valid ? "bg-emerald-500" : "bg-red-500")}
                        style={{ width: `${Math.min(100, (smsCalc.length / 70) * 100)}%` }}
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-1">
                    <label className="flex items-center gap-2 text-xs text-slate-600">
                      <input type="checkbox" {...form.register("emergencyFastTrack")} />
                      突发警情应急绿通（终审后跳过 3–5 分钟冷静期）
                    </label>
                    <Button type="submit" variant="outline" size="sm" disabled={busy !== null}>
                      保存并重跑 6 项体检
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>

            {/* Step 3: 物理双锁测试核验与提交审批 */}
            <Card className={cn(testUnlocked ? "border-emerald-300" : "border-amber-300")}>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-sm">
                  {testUnlocked ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  ) : (
                    <Lock className="h-4 w-4 text-amber-600" />
                  )}
                  Step 3 · 测试组物理双锁核验与提交三审三校
                </CardTitle>
                <CardDescription>
                  护栏 1 硬约束：未先发送四网内部测试白名单组（12 号），全量提交审批按钮强制置灰锁死。
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex flex-wrap items-center gap-3">
                  <Button id="btn-test-send" variant="secondary" onClick={handleTestSend} disabled={!activeIssue || busy !== null}>
                    <Send className="h-3.5 w-3.5" /> ① 发送测试白名单核验（解锁）
                  </Button>
                  <Button
                    id="btn-submit-review"
                    onClick={handleSubmitReview}
                    disabled={!activeIssue || !testUnlocked || activeIssue.status === "PENDING_REVIEW" || activeIssue.status === "COMPLETED" || busy !== null}
                  >
                    <ShieldAlert className="h-3.5 w-3.5" /> ② 提交处室复审
                  </Button>
                  {testUnlocked ? (
                    <Badge variant="success">物理双锁已解锁</Badge>
                  ) : (
                    <Badge variant="warning">待测试核验</Badge>
                  )}
                </div>
                {msg && (
                  <div
                    className={cn(
                      "rounded-md border px-3 py-2 text-xs",
                      msg.tone === "ok"
                        ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                        : "border-red-200 bg-red-50 text-red-700"
                    )}
                  >
                    {msg.text}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          {/* 右侧 40% 真机四态模拟器 */}
          <div className="lg:col-span-5">
            <div className="sticky top-24">
              <PhonePreviewer
                title={watched.title || "平安时报本期标题"}
                summary={watched.summary || "浙江省公安厅新闻中心权威发布。"}
                coverMediaUrl={watched.coverMediaUrl}
                smsFallbackText={watched.smsFallbackText || ""}
                targetUrl={watched.targetUrl}
                shortUrl={watched.shortUrl}
              />
            </div>
          </div>
        </div>
      </WorkspaceShell>
      <PrecheckBar
        precheck={precheck}
        checking={busy === "save"}
        onRecheck={() => handleSaveAndPrecheck()}
      />
    </div>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Copy,
  Sparkles,
  Send,
  Lock,
  CheckCircle2,
  ShieldAlert,
  Upload,
  Users,
  Download,
  X,
  Eye,
} from "lucide-react";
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

const PRESET_COVERS = [
  { url: "/images/pasb-cover-01.svg", label: "冬季反诈守护行动海报" },
  { url: "/images/pasb-cover-02.svg", label: "春运交通安全出行海报" },
];

export default function GovComposePage() {
  const [issues, setIssues] = useState<any[]>([]);
  const [groups, setGroups] = useState<any[]>([]);
  const [activeIssue, setActiveIssue] = useState<any | null>(null);
  const [precheck, setPrecheck] = useState<PrecheckSnapshot | null>(null);
  const [msg, setMsg] = useState<{ text: string; tone: "ok" | "err" } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [customCovers, setCustomCovers] = useState<Array<{ url: string; label: string }>>([]);
  const [uploadingCover, setUploadingCover] = useState(false);
  const coverFileRef = useRef<HTMLInputElement | null>(null);

  const [importOpen, setImportOpen] = useState(false);
  const [importMode, setImportMode] = useState<"new" | "append">("new");
  const [importName, setImportName] = useState("");
  const [importIsTest, setImportIsTest] = useState(false);
  const [importTargetGroupId, setImportTargetGroupId] = useState("");
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importRawText, setImportRawText] = useState("");
  const [importResult, setImportResult] = useState<any | null>(null);
  const [importErr, setImportErr] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const [membersOpen, setMembersOpen] = useState(false);
  const [membersData, setMembersData] = useState<any | null>(null);
  const [membersLoading, setMembersLoading] = useState(false);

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

  function ensureCustomCover(url: string, label?: string) {
    if (!url || PRESET_COVERS.some((c) => c.url === url)) return;
    setCustomCovers((prev) => (prev.some((c) => c.url === url) ? prev : [{ url, label: label ?? "已上传封面图" }, ...prev]));
  }

  function loadIssueIntoForm(issue: any) {
    setActiveIssue(issue);
    setPrecheck(issue.precheckJson as PrecheckSnapshot);
    ensureCustomCover(issue.coverMediaUrl);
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
    if (!importTargetGroupId && grp.length > 0) {
      setImportTargetGroupId(grp[0].id);
    }
    const pick = iss.find((i) => i.status === "DRAFT" || i.status === "TEST_VERIFIED") ?? iss[0];
    if (pick && !activeIssue) {
      loadIssueIntoForm(pick);
    } else if (activeIssue) {
      const updated = iss.find((i) => i.id === activeIssue.id);
      if (updated) loadIssueIntoForm(updated);
    }
  }

  async function handleCoverUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingCover(true);
    setMsg(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await apiFetch<{ mediaUrl: string; fileName: string; size: number }>(
        "/api/internal/gov/media/upload",
        { method: "POST", body: fd }
      );
      ensureCustomCover(res.mediaUrl, `上传：${res.fileName || file.name}`);
      form.setValue("coverMediaUrl", res.mediaUrl, { shouldDirty: true });
      setMsg({
        text: `封面图已上传（${res.fileName || file.name}，${Math.max(1, Math.round(res.size / 1024))} KB），右侧模拟器已实时预览！记得点击“保存并重跑 6 项体检”。`,
        tone: "ok",
      });
    } catch (err: any) {
      setMsg({ text: err.message, tone: "err" });
    } finally {
      setUploadingCover(false);
      if (coverFileRef.current) coverFileRef.current.value = "";
    }
  }

  async function handleImportAudience(e: React.FormEvent) {
    e.preventDefault();
    setImporting(true);
    setImportErr(null);
    setImportResult(null);
    try {
      let res: any;
      if (importFile) {
        const fd = new FormData();
        if (importMode === "append") {
          fd.append("groupId", importTargetGroupId);
        } else {
          fd.append("name", importName.trim());
          fd.append("isTest", String(importIsTest));
        }
        if (importRawText.trim()) fd.append("rawText", importRawText);
        fd.append("file", importFile);
        res = await apiFetch("/api/internal/gov/recipient-groups/import", {
          method: "POST",
          body: fd,
        });
      } else {
        res = await apiFetch("/api/internal/gov/recipient-groups/import", {
          method: "POST",
          body: JSON.stringify(
            importMode === "append"
              ? { groupId: importTargetGroupId, rawText: importRawText }
              : { name: importName.trim(), isTest: importIsTest, rawText: importRawText }
          ),
        });
      }
      setImportResult(res);
      setImportFile(null);
      setImportRawText("");
      const latestGroups = await apiFetch<any[]>("/api/internal/gov/recipient-groups");
      setGroups(latestGroups);
      if (res?.group && !res.group.isTest) {
        form.setValue("recipientGroupId", res.group.id, { shouldDirty: true });
      }
      setMsg({
        text: `号码清单导入完成：发送组「${res.group.name}」新增 ${res.summary.validAdded} 条，当前总计 ${res.group.totalCnt} 条。`,
        tone: "ok",
      });
    } catch (err: any) {
      setImportErr(err.message);
    } finally {
      setImporting(false);
    }
  }

  async function handleViewMembers() {
    const gid = form.getValues("recipientGroupId");
    if (!gid) return;
    setMembersOpen(true);
    setMembersLoading(true);
    setMembersData(null);
    try {
      const data = await apiFetch(`/api/internal/gov/recipient-groups/${gid}/members`);
      setMembersData(data);
    } catch (err: any) {
      setMsg({ text: err.message, tone: "err" });
      setMembersOpen(false);
    } finally {
      setMembersLoading(false);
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
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className="text-xs font-medium">封面图素材</label>
                        <button
                          type="button"
                          onClick={() => coverFileRef.current?.click()}
                          disabled={uploadingCover}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-gov-navy hover:underline disabled:opacity-50"
                        >
                          <Upload className="h-3 w-3" /> {uploadingCover ? "上传中..." : "上传封面"}
                        </button>
                      </div>
                      <input
                        ref={coverFileRef}
                        type="file"
                        accept="image/jpeg,image/png,image/webp,image/gif,image/svg+xml"
                        className="hidden"
                        onChange={handleCoverUpload}
                      />
                      <select
                        className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                        {...form.register("coverMediaUrl")}
                      >
                        {PRESET_COVERS.map((c) => (
                          <option key={c.url} value={c.url}>
                            {c.label}
                          </option>
                        ))}
                        {customCovers.map((c) => (
                          <option key={c.url} value={c.url}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                      {watched.coverMediaUrl && (
                        <div className="flex items-center gap-2 rounded-md border bg-slate-50 p-1.5">
                          <img
                            src={watched.coverMediaUrl}
                            alt="封面缩略图"
                            className="h-8 w-14 rounded object-cover"
                          />
                          <span className="truncate text-[11px] text-slate-600">
                            {customCovers.find((c) => c.url === watched.coverMediaUrl)?.label ??
                              PRESET_COVERS.find((c) => c.url === watched.coverMediaUrl)?.label ??
                              "自定义封面"}
                          </span>
                        </div>
                      )}
                    </div>
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-xs font-medium">全量目标发布组</label>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setImportErr(null);
                              setImportResult(null);
                              setImportOpen(true);
                            }}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-gov-navy hover:underline"
                          >
                            <Users className="h-3 w-3" /> 导入号码清单
                          </button>
                          <button
                            type="button"
                            onClick={handleViewMembers}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 hover:underline"
                          >
                            <Eye className="h-3 w-3" /> 查看明细
                          </button>
                        </div>
                      </div>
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
                      <p className="text-[11px] text-slate-500">
                        支持上传 .csv / .txt 或粘贴多行手机号（AES-128-GCM 加密 + HMAC 去重入库）。
                      </p>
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
                {/* 路线 A：汇网 5G 卡片模板报备状态栏 */}
                {(() => {
                  const tplPayload = (activeIssue?.cardPayloadJson ?? {}) as {
                    huiwangTemplateId?: number;
                    huiwangTemplateStatus?: "PENDING" | "APPROVED" | "REJECTED";
                    huiwangTemplateMessage?: string;
                  };
                  const tplId = tplPayload.huiwangTemplateId;
                  const tplStatus = tplPayload.huiwangTemplateStatus;
                  const labelMap: Record<string, { text: string; variant: "secondary" | "warning" | "success" | "destructive" }> = {
                    PENDING: { text: "审核中", variant: "warning" },
                    APPROVED: { text: "已生效", variant: "success" },
                    REJECTED: { text: "已驳回", variant: "destructive" },
                  };
                  const badge = tplStatus ? labelMap[tplStatus] : { text: "未报备", variant: "secondary" as const };
                  return (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50/70 px-3 py-2 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-gov-navy">汇网 5G 卡片模板报备</span>
                        <Badge variant={badge.variant}>{badge.text}</Badge>
                        {tplId ? (
                          <span className="font-mono text-[11px] text-slate-600">模板 ID：{tplId}</span>
                        ) : (
                          <span className="text-[11px] text-slate-500">请先上传 JPG/PNG/GIF 封面并保存</span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!activeIssue || busy !== null}
                          onClick={async () => {
                            if (!activeIssue) return;
                            setBusy("hw-submit");
                            setMsg(null);
                            try {
                              await apiFetch(`/api/internal/gov/issues/${activeIssue.id}`, {
                                method: "PUT",
                                body: JSON.stringify(form.getValues()),
                              });
                              const res = await apiFetch<{ templateId: number; issue: any }>(
                                `/api/internal/gov/issues/${activeIssue.id}/huiwang-template`,
                                { method: "POST" }
                              );
                              loadIssueIntoForm(res.issue);
                              setMsg({
                                text: `已提交汇网 5G 卡片模板报备（模板 ID：${res.templateId}），当前状态：审核中。`,
                                tone: "ok",
                              });
                            } catch (e: any) {
                              setMsg({ text: e.message, tone: "err" });
                            } finally {
                              setBusy(null);
                            }
                          }}
                        >
                          <Upload className="h-3 w-3" /> 提交 5G 模板报备
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!activeIssue || !tplId || busy !== null}
                          onClick={async () => {
                            if (!activeIssue) return;
                            setBusy("hw-status");
                            setMsg(null);
                            try {
                              const res = await apiFetch<{ templateId: number; status: string; message: string }>(
                                `/api/internal/gov/issues/${activeIssue.id}/huiwang-template/status`
                              );
                              await refresh();
                              setMsg({
                                text: `模板 ${res.templateId} 最新状态：${res.status}${res.message ? `（${res.message}）` : ""}`,
                                tone: res.status === "REJECTED" ? "err" : "ok",
                              });
                            } catch (e: any) {
                              setMsg({ text: e.message, tone: "err" });
                            } finally {
                              setBusy(null);
                            }
                          }}
                        >
                          刷新审核状态
                        </Button>
                      </div>
                    </div>
                  );
                })()}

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

      {/* 号码清单导入弹窗 */}
      {importOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-xl border bg-white p-5 shadow-2xl">
            <div className="flex items-center justify-between border-b pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">导入发送组号码清单</h3>
                <p className="text-[11px] text-slate-500">自动校验 11 位手机号、四网号段识别、去重并以 AES-128-GCM 加密入库</p>
              </div>
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="rounded p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleImportAudience} className="mt-4 space-y-3 text-xs">
              <div className="flex gap-2 rounded-lg bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => setImportMode("new")}
                  className={cn(
                    "flex-1 rounded-md py-1.5 font-medium transition-colors",
                    importMode === "new" ? "bg-white text-gov-navy shadow-sm" : "text-slate-600"
                  )}
                >
                  新建发布组
                </button>
                <button
                  type="button"
                  onClick={() => setImportMode("append")}
                  className={cn(
                    "flex-1 rounded-md py-1.5 font-medium transition-colors",
                    importMode === "append" ? "bg-white text-gov-navy shadow-sm" : "text-slate-600"
                  )}
                >
                  向已有组追加（含测试白名单）
                </button>
              </div>

              {importMode === "new" ? (
                <div className="space-y-2">
                  <div>
                    <label className="mb-1 block font-medium">新发布组名称</label>
                    <Input
                      value={importName}
                      onChange={(e) => setImportName(e.target.value)}
                      placeholder="例如：2027春运专项发布组"
                      required
                    />
                  </div>
                  <label className="flex items-center gap-2 text-[11px] text-slate-600">
                    <input
                      type="checkbox"
                      checked={importIsTest}
                      onChange={(e) => setImportIsTest(e.target.checked)}
                    />
                    设为内部测试白名单组（护栏 1 物理隔离，不会出现在全量发送下拉框）
                  </label>
                </div>
              ) : (
                <div>
                  <label className="mb-1 block font-medium">选择目标发送组</label>
                  <select
                    className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                    value={importTargetGroupId}
                    onChange={(e) => setImportTargetGroupId(e.target.value)}
                  >
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.isTest ? "[测试组] " : "[发布组] "}
                        {g.name} ({g.totalCnt} 人)
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="font-medium">上传 CSV / TXT 文件（≤10MB，选填）</label>
                  <a
                    href="/api/internal/gov/recipient-groups/template"
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-gov-navy hover:underline"
                  >
                    <Download className="h-3 w-3" /> 下载 CSV 模板
                  </a>
                </div>
                <input
                  type="file"
                  accept=".csv,.txt,text/csv,text/plain"
                  onChange={(e) => setImportFile(e.target.files?.[0] ?? null)}
                  className="block w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-xs file:mr-3 file:rounded file:border-0 file:bg-slate-100 file:px-2.5 file:py-1 file:text-xs file:font-medium"
                />
                {importFile && (
                  <div className="text-[11px] text-emerald-700">已选择文件：{importFile.name}</div>
                )}
              </div>

              <div>
                <label className="mb-1 block font-medium">或直接粘贴手机号（支持换行 / 逗号 / 空格分隔）</label>
                <Textarea
                  rows={4}
                  value={importRawText}
                  onChange={(e) => setImportRawText(e.target.value)}
                  placeholder={"13857100001\n18957100002,备注\n18657100003 19257100004"}
                  className="font-mono text-xs"
                />
              </div>

              {importErr && (
                <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-700">{importErr}</div>
              )}

              {importResult && (
                <div className="space-y-1 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-emerald-900">
                  <div className="font-semibold">
                    导入成功：{importResult.group.name}（当前共 {importResult.group.totalCnt} 人）
                  </div>
                  <div>
                    新增 {importResult.summary.validAdded} 条 · 去重跳过 {importResult.summary.duplicatesSkipped} 条 · 非法忽略 {importResult.summary.invalidCount} 条
                  </div>
                  <div className="font-mono text-[11px]">
                    移动 {importResult.summary.carrierBreakdown.CMCC} / 电信 {importResult.summary.carrierBreakdown.CTCC} / 联通 {importResult.summary.carrierBreakdown.CUCC} / 广电192 {importResult.summary.carrierBreakdown.CBN}
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setImportOpen(false)}>
                  关闭
                </Button>
                <Button type="submit" size="sm" disabled={importing}>
                  <Upload className="h-3.5 w-3.5" /> {importing ? "加密导入中..." : "开始校验并导入"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 发送组脱敏号码明细弹窗 */}
      {membersOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-xl border bg-white p-5 shadow-2xl">
            <div className="flex items-center justify-between border-b pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">发送组脱敏号码明细（仅展示前 50 条）</h3>
                <p className="text-[11px] text-slate-500">
                  {membersData?.group?.name ?? "加载中..."} · 全程脱敏展示，严禁前端暴露明文
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMembersOpen(false)}
                className="rounded p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {membersLoading ? (
              <div className="py-8 text-center text-xs text-slate-500">正在加载...</div>
            ) : membersData ? (
              <div className="mt-3 space-y-3 text-xs">
                <div className="grid grid-cols-4 gap-2 rounded-lg bg-slate-50 p-2.5 text-center font-mono text-[11px]">
                  <div>移动: <strong>{membersData.carrierBreakdown.CMCC}</strong></div>
                  <div>电信: <strong>{membersData.carrierBreakdown.CTCC}</strong></div>
                  <div>联通: <strong>{membersData.carrierBreakdown.CUCC}</strong></div>
                  <div>广电: <strong>{membersData.carrierBreakdown.CBN}</strong></div>
                </div>
                <div className="max-h-64 overflow-y-auto rounded-lg border">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 border-b bg-slate-50 text-slate-600">
                      <tr>
                        <th className="p-2">脱敏手机号</th>
                        <th className="p-2">归属运营商</th>
                        <th className="p-2">入库时间</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {membersData.members.map((m: any) => (
                        <tr key={m.id}>
                          <td className="p-2 font-mono">{m.mobileMask}</td>
                          <td className="p-2 font-mono">{m.carrier}</td>
                          <td className="p-2 text-slate-500">{new Date(m.createdAt).toLocaleString("zh-CN")}</td>
                        </tr>
                      ))}
                      {membersData.members.length === 0 && (
                        <tr>
                          <td colSpan={3} className="p-4 text-center text-slate-400">暂无成员</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-500">
                  <span>组内总数：{membersData.total} 人</span>
                  <Button type="button" variant="outline" size="sm" onClick={() => setMembersOpen(false)}>
                    关闭
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

"use client";

import { useEffect, useState } from "react";
import { Search, Download, CheckCircle2, X, TrendingDown, ShieldCheck } from "lucide-react";
import { WorkspaceShell } from "@/components/layout/WorkspaceShell";
import { EChart } from "@/components/charts/EChart";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Input } from "@/components/ui/primitives";
import { apiFetch, formatNum, formatPct, cn } from "@/lib/utils";

export default function GovReportsPage() {
  const [overview, setOverview] = useState<any>(null);
  const [exportsList, setExportsList] = useState<any[]>([]);
  const [traceQuery, setTraceQuery] = useState("PM-2027001-00585");
  const [traceRecord, setTraceRecord] = useState<any>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function refresh() {
    const [ov, ex] = await Promise.all([
      apiFetch("/api/internal/gov/reports/overview"),
      apiFetch<any[]>("/api/internal/gov/exports"),
    ]);
    setOverview(ov);
    setExportsList(ex);
  }

  useEffect(() => {
    refresh().catch(() => {});
  }, []);

  async function runTrace() {
    setMsg(null);
    try {
      const res = await apiFetch(`/api/internal/gov/reports/trace?q=${encodeURIComponent(traceQuery)}`);
      if (!res.found) {
        setMsg(`未查询到与「${traceQuery}」匹配的母单记录`);
        return;
      }
      setTraceRecord(res.record);
      setDrawerOpen(true);
    } catch (e: any) {
      setMsg(e.message);
    }
  }

  async function createExport(includePlain: boolean) {
    try {
      const task = await apiFetch("/api/internal/gov/exports", {
        method: "POST",
        body: JSON.stringify({ includePlain }),
      });
      await refresh();
      setMsg(
        includePlain
          ? `已创建明文导出申请 ${task.id.slice(-6)}（需安全保密员或终审领导双人审批后才可下载）`
          : `脱敏融合报表已生成！SHA-256 摘要：${task.fileSha256?.slice(0, 16)}...`
      );
    } catch (e: any) {
      setMsg(e.message);
    }
  }

  const kpi = overview?.kpi;
  const quotaRatio = kpi ? kpi.usedQuota / kpi.annualQuota : 0;

  const vendorOption = {
    tooltip: { trigger: "axis" as const },
    legend: { data: ["阅信送达", "厂商解析", "曝光 PV", "点击 PV"], bottom: 0, textStyle: { fontSize: 11 } },
    grid: { top: 24, left: 42, right: 16, bottom: 42 },
    xAxis: {
      type: "category" as const,
      data: (overview?.vendorFunnel ?? []).map((v: any) => v.vendor),
    },
    yAxis: { type: "value" as const },
    series: [
      { name: "阅信送达", type: "bar" as const, data: (overview?.vendorFunnel ?? []).map((v: any) => v.aimDelivered), itemStyle: { color: "#0B2E59" } },
      { name: "厂商解析", type: "bar" as const, data: (overview?.vendorFunnel ?? []).map((v: any) => v.aimParsed), itemStyle: { color: "#0D9488" } },
      { name: "曝光 PV", type: "bar" as const, data: (overview?.vendorFunnel ?? []).map((v: any) => v.exposedPv), itemStyle: { color: "#0284C7" } },
      { name: "点击 PV", type: "bar" as const, data: (overview?.vendorFunnel ?? []).map((v: any) => v.clickedPv), itemStyle: { color: "#D97706" } },
    ],
  };

  const carrierPie = {
    tooltip: { trigger: "item" as const },
    series: [
      {
        type: "pie" as const,
        radius: ["45%", "72%"],
        data: [
          { value: kpi?.rcsDirect ?? 0, name: "5G 消息直达", itemStyle: { color: "#0B2E59" } },
          { value: kpi?.aimDelivered ?? 0, name: "5G 阅信回落", itemStyle: { color: "#0D9488" } },
          { value: kpi?.smsDelivered ?? 0, name: "传统短信兜底", itemStyle: { color: "#D97706" } },
          { value: kpi?.excluded ?? 0, name: "非正常剔除", itemStyle: { color: "#94A3B8" } },
        ],
      },
    ],
  };

  return (
    <WorkspaceShell
      area="gov"
      title="G3 · 融合报表、厂商漏斗与半年结算"
      subtitle="5G 消息 + 三级智能回落 + 华为/小米/OPPO/VIVO/荣耀/苹果 解析·曝光·点击同表分析"
    >
      {/* 顶部 4 张 KPI 卡 */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>年度 588 万配额水位</CardDescription>
            <CardTitle className="text-2xl font-bold">
              {kpi ? formatNum(kpi.usedQuota) : "—"}
              <span className="ml-1 text-xs font-normal text-muted-foreground">/ 588 万</span>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
              <div
                className={cn(
                  "h-full",
                  quotaRatio >= 0.95 ? "bg-red-500" : quotaRatio >= 0.85 ? "bg-amber-500" : "bg-gov-navy"
                )}
                style={{ width: `${Math.min(100, Math.max(2, quotaRatio * 100))}%` }}
              />
            </div>
            <div className="mt-1.5 flex justify-between text-[11px] text-slate-500">
              <span>水位 {formatPct(quotaRatio)}</span>
              <span>预警 85% / 95%</span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>综合发送成功率（剔除非正常号）</CardDescription>
            <CardTitle className="flex items-center gap-2 text-2xl font-bold text-emerald-700">
              {kpi ? formatPct(kpi.adjustedSuccessRate) : "—"}
              <Badge variant="success">≥98% 达标</Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-slate-500">
            送达 {formatNum(kpi?.delivered ?? 0)} / 有效分母 {formatNum((kpi?.total ?? 0) - (kpi?.excluded ?? 0))}（剔除 {formatNum(kpi?.excluded ?? 0)}）
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>5G 消息直达占比（billCount 防重）</CardDescription>
            <CardTitle className="text-2xl font-bold text-gov-navy">
              {kpi ? formatPct(kpi.rcsRatio) : "—"}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-slate-500">
            阅信解析 {formatNum(kpi?.aimParsedCnt ?? 0)} · 曝光 {formatNum(kpi?.exposedPv ?? 0)} · 点击 {formatNum(kpi?.clickedPv ?? 0)}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>智能路由降本节省（估算）</CardDescription>
            <CardTitle className="flex items-center gap-1.5 text-2xl font-bold text-teal-700">
              <TrendingDown className="h-5 w-5" />
              {kpi ? formatNum(kpi.estimatedSavedMsgs) : "—"}
              <span className="text-xs font-normal">条</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] text-slate-500">
            母单计费锁合计：{formatNum(kpi?.billCount ?? 0)} 条（零双计费）
          </CardContent>
        </Card>
      </div>

      {/* 3 秒全链路溯源 + 异步导出 */}
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-white p-3.5 shadow-sm">
        <div className="flex flex-1 items-center gap-2">
          <Input
            className="max-w-xs font-mono text-xs"
            value={traceQuery}
            onChange={(e) => setTraceQuery(e.target.value)}
            placeholder="输入 11 位手机号或 parentMsgId 溯源..."
          />
          <Button size="sm" onClick={runTrace}>
            <Search className="h-3.5 w-3.5" /> 3 秒全链路溯源
          </Button>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => createExport(false)}>
            <Download className="h-3.5 w-3.5" /> 导出脱敏报表 (CSV)
          </Button>
          <Button variant="secondary" size="sm" onClick={() => createExport(true)}>
            <ShieldCheck className="h-3.5 w-3.5" /> 申请明文导出（双人审批）
          </Button>
        </div>
      </div>

      {msg && (
        <div className="mt-3 rounded-lg border border-sky-200 bg-sky-50 px-4 py-2 text-xs text-sky-900">{msg}</div>
      )}

      {/* ECharts 图表区 */}
      <div className="mt-5 grid gap-5 lg:grid-cols-12">
        <Card className="lg:col-span-8">
          <CardHeader>
            <CardTitle className="text-sm">手机厂商级传播效果漏斗（阅信送达 → 解析 → 曝光 → 点击）</CardTitle>
          </CardHeader>
          <CardContent>
            <EChart option={vendorOption} className="h-64 w-full" />
          </CardContent>
        </Card>
        <Card className="lg:col-span-4">
          <CardHeader>
            <CardTitle className="text-sm">三级智能回落终态渠道分布</CardTitle>
          </CardHeader>
          <CardContent>
            <EChart option={carrierPie} className="h-64 w-full" />
          </CardContent>
        </Card>
      </div>

      {/* 同表融合报表 */}
      <Card className="mt-5">
        <CardHeader>
          <CardTitle className="text-sm">期次同表融合报表（5G / 阅信 / 短信 / 漏斗）</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b bg-slate-50 text-slate-600">
              <tr>
                <th className="p-2.5">期次</th>
                <th className="p-2.5">状态</th>
                <th className="p-2.5 text-right">总量</th>
                <th className="p-2.5 text-right">送达</th>
                <th className="p-2.5 text-right">剔除</th>
                <th className="p-2.5 text-right">综合成功率</th>
                <th className="p-2.5 text-right">5G 直达</th>
                <th className="p-2.5 text-right">阅信回落</th>
                <th className="p-2.5 text-right">短信兜底</th>
                <th className="p-2.5 text-right">阅信解析率</th>
                <th className="p-2.5 text-right">曝光/点击 PV</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {(overview?.issueRows ?? []).map((r: any) => (
                <tr key={r.issueId} className="hover:bg-slate-50/70">
                  <td className="p-2.5 font-mono font-semibold text-gov-navy">{r.issueNo}</td>
                  <td className="p-2.5"><Badge variant={r.status === "COMPLETED" ? "success" : "secondary"}>{r.status}</Badge></td>
                  <td className="p-2.5 text-right">{formatNum(r.total)}</td>
                  <td className="p-2.5 text-right">{formatNum(r.delivered)}</td>
                  <td className="p-2.5 text-right text-slate-500">{formatNum(r.excluded)}</td>
                  <td className="p-2.5 text-right font-semibold text-emerald-700">{r.total > 0 ? formatPct(r.adjustedSuccessRate) : "—"}</td>
                  <td className="p-2.5 text-right">{formatNum(r.rcsDirect)}</td>
                  <td className="p-2.5 text-right">{formatNum(r.aimDelivered)}</td>
                  <td className="p-2.5 text-right">{formatNum(r.smsDelivered)}</td>
                  <td className="p-2.5 text-right">{r.aimDelivered > 0 ? formatPct(r.parseRate, 1) : "—"}</td>
                  <td className="p-2.5 text-right">{formatNum(r.exposedPv)} / {formatNum(r.clickedPv)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      {/* 异步导出任务列表 */}
      {exportsList.length > 0 && (
        <Card className="mt-5">
          <CardHeader>
            <CardTitle className="text-sm">异步导出任务管理器（24 小时自动失效）</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {exportsList.slice(0, 6).map((ex) => (
              <div key={ex.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs">
                <div className="flex items-center gap-2">
                  <Badge variant={ex.status === "READY" ? "success" : "warning"}>{ex.status}</Badge>
                  <span className="font-mono">{ex.id.slice(-8)}</span>
                  <span>{ex.includePlain ? "含明文手机号（需双人审批）" : "默认脱敏"}</span>
                  {ex.fileSha256 && <span className="font-mono text-[11px] text-slate-400">SHA256: {ex.fileSha256.slice(0, 14)}...</span>}
                </div>
                {ex.status === "READY" && ex.fileUrl && (
                  <a href={ex.fileUrl} className="text-gov-navy underline">下载 CSV</a>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* 右侧单号 3 秒溯源抽屉 */}
      {drawerOpen && traceRecord && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40 backdrop-blur-sm">
          <div className="h-full w-full max-w-md overflow-y-auto bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b pb-3">
              <div>
                <h3 className="text-base font-bold">母子单 3 秒全链路溯源</h3>
                <p className="font-mono text-xs text-slate-500">{traceRecord.parentMsgId}</p>
              </div>
              <button type="button" onClick={() => setDrawerOpen(false)} className="rounded p-1 hover:bg-slate-100">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-3 text-xs">
              <div>脱敏号码：<strong>{traceRecord.mobileMask}</strong></div>
              <div>运营商：<strong>{traceRecord.carrier}</strong></div>
              <div>终端厂商：<strong>{traceRecord.vendorBrand ?? "—"}</strong></div>
              <div>终态渠道：<strong>{traceRecord.finalChannel ?? "剔除"}</strong></div>
              <div>计费条数：<strong>{traceRecord.billCount}（Lua锁防重）</strong></div>
              <div>终态：<strong>{traceRecord.finalStatus}</strong></div>
            </div>
            <div className="mt-5 space-y-3">
              <div className="text-xs font-semibold text-slate-600">子单投递与回执轨迹</div>
              {traceRecord.attempts.map((a: any) => (
                <div key={a.id} className="relative rounded-lg border border-slate-200 p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">第 {a.attemptNo} 跳 · {a.channelFormat}</span>
                    <Badge variant={a.sendStatus === "DELIVRD" ? "success" : "warning"}>{a.sendStatus}</Badge>
                  </div>
                  <div className="mt-1.5 space-y-0.5 text-[11px] text-slate-600">
                    <div>驱动模式：{a.driverMode} · 通道：{a.channelConfigId}</div>
                    <div>错误码归一化：{a.rawErrCode} → <strong>{a.stdErrCode}</strong></div>
                    {a.parseStatus && <div>阅信厂商解析状态：{a.parseStatus}</div>}
                    <div>耗时：{a.deliverMs ?? 0} ms</div>
                  </div>
                </div>
              ))}
              {traceRecord.attempts.length === 0 && (
                <div className="flex items-center gap-2 rounded-lg border bg-amber-50 p-3 text-xs text-amber-800">
                  <CheckCircle2 className="h-4 w-4" /> 发前清洗阶段直接剔除（{traceRecord.excludeReason}），不计入分母。
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </WorkspaceShell>
  );
}

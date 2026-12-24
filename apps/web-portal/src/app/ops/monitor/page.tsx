"use client";

import { useEffect, useState } from "react";
import { RefreshCw, ArrowLeftRight, AlertTriangle, CheckCircle2 } from "lucide-react";
import { WorkspaceShell } from "@/components/layout/WorkspaceShell";
import { EChart } from "@/components/charts/EChart";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/primitives";
import { apiFetch, formatNum, formatPct, cn } from "@/lib/utils";

export default function OpsMonitorPage() {
  const [data, setData] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);

  async function refresh() {
    const res = await apiFetch("/api/internal/ops/monitor");
    setData(res);
  }

  useEffect(() => {
    refresh().catch(() => {});
    const es = new EventSource("/api/internal/events/stream");
    es.onmessage = (ev) => {
      try {
        const msgObj = JSON.parse(ev.data);
        if (msgObj.type === "CARRIER_ALERT" || msgObj.type === "BATCH_PROGRESS") {
          refresh().catch(() => {});
        }
      } catch {
        // ignore
      }
    };
    return () => es.close();
  }, []);

  async function recoverCmcc() {
    await apiFetch("/api/internal/sandbox/recover-cmcc", { method: "POST" });
    setMsg("中国移动主通道已恢复健康并切回主线流量。");
    await refresh();
  }

  async function injectCmccFault() {
    await apiFetch("/api/internal/sandbox/fault-cmcc", { method: "POST" });
    setMsg("已注入 GW_DISCONN 故障，中国移动流量已秒切甘霖智讯热备通道。");
    await refresh();
  }

  const timelinessOption = {
    backgroundColor: "transparent",
    tooltip: { trigger: "axis" as const },
    grid: { top: 24, left: 45, right: 20, bottom: 30 },
    xAxis: {
      type: "category" as const,
      data: (data?.timeliness ?? []).map((t: any) => t.bucket),
      axisLabel: { color: "#94a3b8" },
    },
    yAxis: {
      type: "value" as const,
      axisLabel: { color: "#94a3b8", formatter: "{value}%" },
      splitLine: { lineStyle: { color: "#1e293b" } },
    },
    series: [
      {
        name: "回执时效占比",
        type: "bar" as const,
        data: (data?.timeliness ?? []).map((t: any) => t.ratio),
        itemStyle: { color: "#0D9488", borderRadius: [4, 4, 0, 0] },
      },
    ],
  };

  return (
    <WorkspaceShell
      area="ops"
      title="O1 · 四网实时监控大屏"
      subtitle="目标单网 ≥5,000 条/秒 · 四网聚合 ≥20,000 条/秒 · 毫秒级主备自动切流"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900 p-4">
        <div>
          <div className="text-xs text-slate-400">四网聚合实时吞吐能力</div>
          <div className="text-3xl font-bold text-teal-400">
            {data ? formatNum(data.totalTps) : "—"} <span className="text-sm font-normal text-slate-400">条/秒（指标 ≥20,000/s）</span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={injectCmccFault}>
            <AlertTriangle className="h-3.5 w-3.5 text-amber-500" /> 模拟移动断连切备
          </Button>
          <Button size="sm" variant="teal" onClick={recoverCmcc}>
            <CheckCircle2 className="h-3.5 w-3.5" /> 恢复移动主线
          </Button>
          <Button size="sm" variant="outline" className="border-slate-700 bg-slate-800 text-slate-100 hover:bg-slate-700" onClick={refresh}>
            <RefreshCw className="h-3.5 w-3.5" /> 刷新
          </Button>
        </div>
      </div>

      {msg && (
        <div className="mb-4 rounded-lg border border-teal-800 bg-teal-950/60 px-4 py-2 text-xs text-teal-200">{msg}</div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {(data?.metrics ?? []).map((m: any) => (
          <Card key={m.carrier} className={cn("border-slate-800 bg-slate-900 text-slate-100", !m.healthy && "border-amber-500")}>
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm">{m.carrier}</CardTitle>
                <Badge variant={m.healthy ? "success" : "destructive"}>
                  {m.healthy ? "健康在线" : "已切热备"}
                </Badge>
              </div>
              <CardDescription className="text-slate-400">{m.activeChannel}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-1.5 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-400">当前速率</span>
                <span className="font-mono font-bold text-teal-300">{formatNum(m.tps)} /s</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">RTT 延时</span>
                <span className="font-mono">{m.rttMs} ms</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">模拟成功率</span>
                <span className="font-mono text-emerald-400">{formatPct(m.successRate, 1)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">5G 直达率</span>
                <span className="font-mono">{formatPct(m.rcsRate, 1)}</span>
              </div>
              {m.usingBackup && (
                <div className="mt-2 flex items-center gap-1 rounded bg-amber-950/70 px-2 py-1 text-[11px] text-amber-300">
                  <ArrowLeftRight className="h-3 w-3" /> 热备通道接管中
                </div>
              )}
            </CardContent>
          </Card>
        ))}
      </div>

      <Card className="mt-5 border-slate-800 bg-slate-900 text-slate-100">
        <CardHeader>
          <CardTitle className="text-sm">四网回执时效分布（5s / 10s / 30s）</CardTitle>
        </CardHeader>
        <CardContent>
          <EChart option={timelinessOption} className="h-64 w-full" />
        </CardContent>
      </Card>
    </WorkspaceShell>
  );
}

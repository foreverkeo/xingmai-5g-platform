"use client";

import { useEffect, useState } from "react";
import { ArrowLeftRight, Unlock } from "lucide-react";
import { WorkspaceShell } from "@/components/layout/WorkspaceShell";
import { EChart } from "@/components/charts/EChart";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/primitives";
import { apiFetch } from "@/lib/utils";

export default function OpsChannelsPage() {
  const [channels, setChannels] = useState<any[]>([]);
  const [profiles, setProfiles] = useState<any[]>([]);
  const [quarantine, setQuarantine] = useState<any[]>([]);
  const [mnp, setMnp] = useState<any[]>([]);

  async function refresh() {
    const [ch, pr, qu, mn] = await Promise.all([
      apiFetch<any[]>("/api/internal/ops/channels"),
      apiFetch<any[]>("/api/internal/ops/profiles/stats"),
      apiFetch<any[]>("/api/internal/ops/quarantine"),
      apiFetch<any[]>("/api/internal/ops/mnp"),
    ]);
    setChannels(ch);
    setProfiles(pr);
    setQuarantine(qu);
    setMnp(mn);
  }

  useEffect(() => {
    refresh().catch(() => {});
  }, []);

  async function toggleChannel(id: string) {
    await apiFetch(`/api/internal/ops/channels/${id}/switch`, { method: "POST" });
    await refresh();
  }

  async function releaseNumber(hash: string) {
    await apiFetch(`/api/internal/ops/quarantine/${hash}/release`, { method: "POST" });
    await refresh();
  }

  const profileOption = {
    tooltip: { trigger: "item" as const },
    series: [
      {
        type: "pie" as const,
        radius: ["45%", "72%"],
        label: { color: "#e2e8f0" },
        data: profiles.map((p) => ({ name: p.level, value: p.count })),
      },
    ],
  };

  return (
    <WorkspaceShell
      area="ops"
      title="O2 · 四模通道、MNP 库、终端画像与死号隔离池"
      subtitle="管理 DIRECT_API / AGGREGATOR_API / MCP_CLIENT / BROWSER_RPA 四模南向驱动"
    >
      <Card className="border-slate-800 bg-slate-900 text-slate-100">
        <CardHeader>
          <CardTitle className="text-sm">四模南向通道配置池</CardTitle>
          <CardDescription className="text-slate-400">支持主备一键切流与权重调度</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 text-slate-400">
              <tr>
                <th className="p-2.5">通道名称</th>
                <th className="p-2.5">运营商</th>
                <th className="p-2.5">驱动模式</th>
                <th className="p-2.5">TPS 上限 / 权重</th>
                <th className="p-2.5">状态</th>
                <th className="p-2.5 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {channels.map((ch) => (
                <tr key={ch.id}>
                  <td className="p-2.5 font-medium">
                    {ch.name}
                    {ch.isBackup && <Badge variant="warning" className="ml-2">热备</Badge>}
                  </td>
                  <td className="p-2.5 font-mono">{ch.carrier}</td>
                  <td className="p-2.5"><Badge variant="info">{ch.driverMode}</Badge></td>
                  <td className="p-2.5 font-mono">{ch.maxTps} / w:{ch.weight}</td>
                  <td className="p-2.5">
                    <Badge variant={ch.healthy ? "success" : "destructive"}>{ch.healthy ? "在线" : "离线切备"}</Badge>
                  </td>
                  <td className="p-2.5 text-right">
                    <Button size="sm" variant="secondary" onClick={() => toggleChannel(ch.id)}>
                      <ArrowLeftRight className="h-3.5 w-3.5" /> {ch.healthy ? "模拟故障" : "恢复主线"}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <div className="mt-5 grid gap-5 lg:grid-cols-12">
        <Card className="border-slate-800 bg-slate-900 text-slate-100 lg:col-span-5">
          <CardHeader>
            <CardTitle className="text-sm">L1–L4 终端能力画像分布（30 天一步直投）</CardTitle>
            <CardDescription className="text-slate-400">当前 MNP 携号转网路由条目：{mnp.length} 条</CardDescription>
          </CardHeader>
          <CardContent>
            <EChart option={profileOption} className="h-56 w-full" />
          </CardContent>
        </Card>

        <Card className="border-slate-800 bg-slate-900 text-slate-100 lg:col-span-7">
          <CardHeader>
            <CardTitle className="text-sm">连续 3 期空停号死号隔离池（自动拦截降本）</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {quarantine.map((q) => (
              <div key={q.mobileHash} className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs">
                <div>
                  <span className="font-mono font-semibold">{q.mobileMask}</span>
                  <span className="ml-3 text-slate-400">连续失败 {q.consecutiveFails} 期 · 错误码 {q.lastErrCode}</span>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant={q.status === "PAUSED" ? "destructive" : q.status === "RELEASED" ? "success" : "warning"}>
                    {q.status}
                  </Badge>
                  {q.status !== "RELEASED" && (
                    <Button size="sm" variant="teal" onClick={() => releaseNumber(q.mobileHash)}>
                      <Unlock className="h-3 w-3" /> 复核释放
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </WorkspaceShell>
  );
}

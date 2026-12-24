"use client";

import { useEffect, useState } from "react";
import { ShieldAlert, Lock, FileText, Trash2, Plus } from "lucide-react";
import { WorkspaceShell } from "@/components/layout/WorkspaceShell";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Input } from "@/components/ui/primitives";
import { apiFetch } from "@/lib/utils";

export default function OpsSecurityPage() {
  const [whitelists, setWhitelists] = useState<any[]>([]);
  const [logs, setLogs] = useState<any[]>([]);
  const [cidr, setCidr] = useState("");
  const [remark, setRemark] = useState("");
  const [confirmPhrase, setConfirmPhrase] = useState("");
  const [cert, setCert] = useState<any>(null);
  const [moduleFilter, setModuleFilter] = useState("");

  async function refresh() {
    const [wl, lg] = await Promise.all([
      apiFetch<any[]>("/api/internal/ops/security/whitelists").catch(() => []),
      apiFetch<any[]>(`/api/internal/ops/security/audit-logs${moduleFilter ? `?module=${moduleFilter}` : ""}`),
    ]);
    setWhitelists(wl);
    setLogs(lg);
  }

  useEffect(() => {
    refresh().catch(() => {});
  }, [moduleFilter]);

  async function addWhitelist() {
    if (!cidr) return;
    await apiFetch("/api/internal/ops/security/whitelists", {
      method: "POST",
      body: JSON.stringify({ cidr, remark }),
    });
    setCidr("");
    setRemark("");
    await refresh();
  }

  async function deleteWhitelist(id: string) {
    await apiFetch(`/api/internal/ops/security/whitelists/${id}`, { method: "DELETE" });
    await refresh();
  }

  async function runDestroyWizard() {
    const res = await apiFetch("/api/internal/ops/security/destroy-wizard", {
      method: "POST",
      body: JSON.stringify({ confirmPhrase }),
    });
    setCert(res);
    await refresh();
  }

  return (
    <WorkspaceShell
      area="ops"
      title="O5 · 安全合规、180 天+防篡改审计日志与销毁向导"
      subtitle="PostgreSQL 触发器强制 SysAuditLog 只追加防篡改（禁止 UPDATE/DELETE） · AES-128-GCM + HMAC-SHA256"
    >
      <div className="grid gap-5 lg:grid-cols-12">
        <Card className="border-slate-800 bg-slate-900 text-slate-100 lg:col-span-5">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              <Lock className="h-4 w-4 text-teal-400" /> IP 白名单与 2FA 策略
            </CardTitle>
            <CardDescription className="text-slate-400">全员强制开启 TOTP 2FA 双因素认证</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex gap-2">
              <Input
                className="border-slate-700 bg-slate-950 font-mono text-xs text-white"
                placeholder="10.12.0.0/16"
                value={cidr}
                onChange={(e) => setCidr(e.target.value)}
              />
              <Input
                className="border-slate-700 bg-slate-950 text-xs text-white"
                placeholder="备注"
                value={remark}
                onChange={(e) => setRemark(e.target.value)}
              />
              <Button size="sm" variant="teal" onClick={addWhitelist}>
                <Plus className="h-3.5 w-3.5" />
              </Button>
            </div>
            <div className="space-y-1.5">
              {whitelists.map((w) => (
                <div key={w.id} className="flex items-center justify-between rounded border border-slate-800 bg-slate-950 px-3 py-2 text-xs">
                  <div>
                    <span className="font-mono text-teal-300">{w.cidr}</span>
                    <span className="ml-2 text-slate-400">{w.remark}</span>
                  </div>
                  <button type="button" onClick={() => deleteWhitelist(w.id)} className="text-slate-500 hover:text-red-400">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card className="border-red-900/70 bg-slate-900 text-slate-100 lg:col-span-7">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm text-red-300">
              <ShieldAlert className="h-4 w-4" /> 合同终止：加密返还打包 + 不可逆销毁确认书生成向导
            </CardTitle>
            <CardDescription className="text-slate-400">
              请输入精确口令：<code className="font-mono text-amber-300">确认生成合同终止销毁确认书</code>（演示模式不物理删库）
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex gap-2">
              <Input
                className="border-slate-700 bg-slate-950 text-xs text-white"
                value={confirmPhrase}
                onChange={(e) => setConfirmPhrase(e.target.value)}
                placeholder="确认生成合同终止销毁确认书"
              />
              <Button variant="destructive" size="sm" onClick={runDestroyWizard}>
                生成销毁确认书
              </Button>
            </div>
            {cert && (
              <div className="rounded-lg border border-amber-700 bg-amber-950/40 p-3 text-xs">
                {cert.ok ? (
                  <>
                    <div className="font-bold text-amber-300">确认书编号：{cert.certificateNo}</div>
                    <div className="mt-1 font-mono text-[11px] text-slate-300">归档清单 SHA-256：{cert.archiveManifestSha256}</div>
                    <div className="mt-1 text-slate-400">{cert.note}</div>
                  </>
                ) : (
                  <div className="text-red-300">{cert.message}</div>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Card className="mt-5 border-slate-800 bg-slate-900 text-slate-100">
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2 text-sm">
              <FileText className="h-4 w-4 text-teal-400" /> 只追加防篡改操作审计日志（留存 ≥180 天）
            </CardTitle>
          </div>
          <select
            className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200"
            value={moduleFilter}
            onChange={(e) => setModuleFilter(e.target.value)}
          >
            <option value="">全部模块</option>
            <option value="AUTH">AUTH</option>
            <option value="COMPOSE">COMPOSE</option>
            <option value="APPROVAL">APPROVAL</option>
            <option value="CHANNEL">CHANNEL</option>
            <option value="RPA_HITL">RPA_HITL</option>
            <option value="SANDBOX">SANDBOX</option>
            <option value="OPENAPI_V1">OPENAPI_V1</option>
          </select>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 text-slate-400">
              <tr>
                <th className="p-2">时间</th>
                <th className="p-2">模块</th>
                <th className="p-2">动作</th>
                <th className="p-2">操作人</th>
                <th className="p-2">IP</th>
                <th className="p-2">结果</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {logs.slice(0, 40).map((l) => (
                <tr key={l.id}>
                  <td className="p-2 font-mono text-[11px] text-slate-400">{new Date(l.createdAt).toLocaleString("zh-CN")}</td>
                  <td className="p-2"><Badge variant="info">{l.module}</Badge></td>
                  <td className="p-2 font-mono">{l.action}</td>
                  <td className="p-2">{l.realName ?? l.userId ?? "SYSTEM"}</td>
                  <td className="p-2 font-mono text-slate-400">{l.clientIp}</td>
                  <td className="p-2">
                    <Badge variant={l.result === "SUCCESS" ? "success" : "destructive"}>{l.result}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </WorkspaceShell>
  );
}

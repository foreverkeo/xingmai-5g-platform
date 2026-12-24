"use client";

import { useEffect, useState } from "react";
import { Bot, CheckCircle2, Clock } from "lucide-react";
import { WorkspaceShell } from "@/components/layout/WorkspaceShell";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/primitives";
import { apiFetch } from "@/lib/utils";

export default function OpsFilingsPage() {
  const [data, setData] = useState<{ chatbot: any; bindings: any[] } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    apiFetch("/api/internal/ops/filings").then(setData).catch(() => {});
  }, []);

  async function triggerFilingRpa(carrier: string) {
    const res = await apiFetch("/api/internal/ops/filings/trigger-rpa", {
      method: "POST",
      body: JSON.stringify({ carrier }),
    });
    setMsg(`已为 ${carrier} 触发 Mode 4 自动报备任务 ${res.jobId.slice(-6)}，请前往「浏览器接管」完成人工 2FA 放行。`);
  }

  return (
    <WorkspaceShell
      area="ops"
      title="O4 · 四网 Chatbot 并行报备进度追踪"
      subtitle="移动 / 电信 / 联通 / 广电 192 签名、菜单与资质并行申报（支持一键拉起 Mode 4 自动填报）"
    >
      {msg && (
        <div className="mb-4 rounded-lg border border-teal-700 bg-teal-950/60 px-4 py-2 text-xs text-teal-200">{msg}</div>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        {(data?.bindings ?? []).map((b) => (
          <Card key={b.id} className="border-slate-800 bg-slate-900 text-slate-100">
            <CardHeader>
              <div className="flex items-center justify-between">
                <CardTitle className="text-base">{b.carrier} · {b.cspId}</CardTitle>
                <Badge variant={b.auditStatus === "APPROVED" ? "success" : "warning"}>
                  {b.auditStatus === "APPROVED" ? (
                    <span className="inline-flex items-center gap-1"><CheckCircle2 className="h-3 w-3" /> 已上线</span>
                  ) : (
                    <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" /> 审核中</span>
                  )}
                </Badge>
              </div>
              <CardDescription className="font-mono text-[11px] text-slate-400">{b.chatbotUri}</CardDescription>
            </CardHeader>
            <CardContent className="flex items-center justify-between text-xs">
              <span className="text-slate-400">品牌：{data?.chatbot?.brandName}</span>
              <Button size="sm" variant="secondary" onClick={() => triggerFilingRpa(b.carrier)}>
                <Bot className="h-3.5 w-3.5" /> 触发 Mode 4 自动填报
              </Button>
            </CardContent>
          </Card>
        ))}
      </div>
    </WorkspaceShell>
  );
}

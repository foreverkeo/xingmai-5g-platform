"use client";

import { useEffect, useState } from "react";
import { ShieldCheck, CheckCircle2, Clock } from "lucide-react";
import { utf8ByteLength, UP24_MAX_BYTES } from "@xingmai/shared-types";
import { WorkspaceShell } from "@/components/layout/WorkspaceShell";
import { PhonePreviewer } from "@/components/phone-preview/PhonePreviewer";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/primitives";
import { apiFetch, cn } from "@/lib/utils";

export default function GovBrandPage() {
  const [data, setData] = useState<{ chatbot: any; bindings: any[] } | null>(null);

  useEffect(() => {
    apiFetch("/api/internal/gov/brand").then(setData).catch(() => {});
  }, []);

  const bot = data?.chatbot;
  const entries = bot?.menuJson?.entries ?? [];

  return (
    <WorkspaceShell
      area="gov"
      title="G4 · 品牌认证与 UP 2.4 3×4 固定菜单"
      subtitle="实时展示【浙江省公安厅新闻中心】四网审核状态与菜单项 UTF-8 ≤25 Bytes 合规校验"
    >
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-7">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <img src="/images/pasb-logo.svg" alt="logo" className="h-9 w-9 rounded-lg" />
                {bot?.brandName ?? "浙江省公安厅新闻中心"}
                <ShieldCheck className="h-5 w-5 text-amber-500" />
              </CardTitle>
              <CardDescription>{bot?.description}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-2 text-xs sm:grid-cols-2">
              <div className="rounded-lg bg-slate-50 p-3">简称：<strong>{bot?.shortName ?? "平安时报"}</strong></div>
              <div className="rounded-lg bg-slate-50 p-3">短信签名：<strong>{bot?.signature}</strong></div>
              <div className="rounded-lg bg-slate-50 p-3">服务热线：<strong>{bot?.servicePhone ?? "96110"}</strong></div>
              <div className="rounded-lg bg-slate-50 p-3">菜单版本：<strong>v{bot?.activeVersion ?? 1}</strong></div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-sm">四网 Chatbot 接入与审核状态</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {(data?.bindings ?? []).map((b) => (
                <div key={b.id} className="flex items-center justify-between rounded-lg border px-3 py-2.5 text-xs">
                  <div>
                    <div className="font-semibold">{b.carrier} · {b.cspId}</div>
                    <div className="font-mono text-[11px] text-slate-500">{b.chatbotUri}</div>
                  </div>
                  <Badge variant={b.auditStatus === "APPROVED" ? "success" : "warning"}>
                    {b.auditStatus === "APPROVED" ? (
                      <span className="inline-flex items-center gap-1"><CheckCircle2 className="h-3 w-3" /> 已通过</span>
                    ) : (
                      <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" /> 审核中</span>
                    )}
                  </Badge>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-sm">3×4 固定菜单 UTF-8 字节实时合规表（硬上限 {UP24_MAX_BYTES} Bytes）</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-3">
              {entries.map((e: any, idx: number) => (
                <div key={idx} className="rounded-lg border p-3 text-xs">
                  <div className="mb-2 flex items-center justify-between border-b pb-1.5 font-bold">
                    <span>{e.displayText}</span>
                    <span className={cn("font-mono text-[10px]", utf8ByteLength(e.displayText) <= UP24_MAX_BYTES ? "text-emerald-600" : "text-red-600")}>
                      {utf8ByteLength(e.displayText)}B
                    </span>
                  </div>
                  <div className="space-y-1">
                    {(e.subEntries ?? []).map((sub: any, sIdx: number) => {
                      const bLen = utf8ByteLength(sub.displayText);
                      return (
                        <div key={sIdx} className="flex items-center justify-between text-[11px] text-slate-600">
                          <span>{sub.displayText}</span>
                          <span className={cn("font-mono", bLen <= UP24_MAX_BYTES ? "text-emerald-600" : "text-red-600")}>{bLen}B</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>

        <div className="lg:col-span-5">
          <PhonePreviewer
            title="平安时报 2027年第1期 | 全省冬季反诈守护行动全面启动"
            summary="点击下方 3×4 固定菜单体验手机端交互展开效果。"
            coverMediaUrl="/images/pasb-cover-01.svg"
            smsFallbackText="【浙江省公安厅新闻中心】欢迎关注《平安时报》5G消息服务。"
            menuEntries={entries.length ? entries : undefined}
          />
        </div>
      </div>
    </WorkspaceShell>
  );
}

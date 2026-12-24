"use client";

import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { LoginRequestSchema, type LoginRequest } from "@xingmai/shared-types";
import { ShieldCheck, Lock, KeyRound, ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle, Input } from "@/components/ui/primitives";
import { apiFetch, cn } from "@/lib/utils";

const ROLE_CARDS = [
  { username: "editor_zhang", name: "张编辑", role: "GOV_EDITOR", area: "政务编发端", desc: "编发、体检与测试组核验", home: "/gov/compose" },
  { username: "reviewer_chen", name: "陈处长", role: "GOV_REVIEWER", area: "政务编发端", desc: "处室复审（互斥禁审本人）", home: "/gov/approvals" },
  { username: "approver_wang", name: "王主任", role: "GOV_APPROVER", area: "政务编发端", desc: "分管终审、口令签发与熔断", home: "/gov/approvals" },
  { username: "ops_li", name: "李工", role: "OPS_ADMIN", area: "星脉运维中台", desc: "四网监控、切流与 Agent 接管", home: "/ops/monitor" },
  { username: "sec_zhao", name: "赵科", role: "SEC_ADMIN", area: "星脉运维中台", desc: "白名单、明文复核与销毁向导", home: "/ops/security" },
  { username: "auditor_sun", name: "孙审计", role: "AUDITOR", area: "只读合规", desc: "融合报表与 180 天审计日志", home: "/gov/reports" },
];

export default function LoginPage() {
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const form = useForm<LoginRequest>({
    resolver: zodResolver(LoginRequestSchema),
    defaultValues: {
      username: "editor_zhang",
      password: "Xingmai@2027",
      totpCode: "202700",
    },
  });

  const selectedUsername = form.watch("username");

  async function onSubmit(values: LoginRequest) {
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiFetch("/api/internal/auth/login", {
        method: "POST",
        body: JSON.stringify(values),
      });
      const role = res.user.role as string;
      const target =
        role === "OPS_ADMIN"
          ? "/ops/monitor"
          : role === "SEC_ADMIN"
          ? "/ops/security"
          : role === "AUDITOR"
          ? "/gov/reports"
          : role === "GOV_EDITOR"
          ? "/gov/compose"
          : "/gov/approvals";
      window.location.href = target;
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col justify-center bg-gradient-to-br from-slate-900 via-gov-navy to-slate-900 px-4 py-10">
      <div className="mx-auto grid w-full max-w-5xl gap-8 md:grid-cols-12 md:items-center">
        <div className="space-y-6 text-white md:col-span-7">
          <div className="flex items-center gap-3">
            <img src="/images/pasb-logo.svg" alt="平安时报" className="h-12 w-12 rounded-xl shadow-lg" />
            <div>
              <h1 className="text-2xl font-bold tracking-tight">星脉 5G 消息融合云通信平台</h1>
              <p className="text-xs text-sky-200">浙江省公安厅新闻中心 · 《平安时报》2027 政务融媒底座</p>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {ROLE_CARDS.map((rc) => {
              const active = selectedUsername === rc.username;
              return (
                <button
                  key={rc.username}
                  type="button"
                  onClick={() => {
                    form.setValue("username", rc.username);
                    form.setValue("password", "Xingmai@2027");
                    form.setValue("totpCode", "202700");
                  }}
                  className={cn(
                    "rounded-xl border p-3 text-left transition-all",
                    active
                      ? "border-amber-400 bg-white/15 shadow-md"
                      : "border-white/15 bg-white/5 hover:border-white/30 hover:bg-white/10"
                  )}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold">{rc.name}</span>
                    <span className="rounded bg-white/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-200">
                      {rc.area}
                    </span>
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-amber-200">{rc.username} · {rc.role}</div>
                  <p className="mt-1 text-[11px] text-slate-300">{rc.desc}</p>
                </button>
              );
            })}
          </div>
          <p className="text-[11px] text-slate-300">
            统一演示密码：<code className="rounded bg-white/10 px-1.5 py-0.5 font-mono">Xingmai@2027</code> · 演示 2FA 动态码：
            <code className="rounded bg-white/10 px-1.5 py-0.5 font-mono">202700</code>
          </p>
        </div>

        <Card className="border-slate-200/80 shadow-2xl md:col-span-5">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg">
              <ShieldCheck className="h-5 w-5 text-gov-navy" />
              统一安全登录（IP 白名单 + 2FA）
            </CardTitle>
            <CardDescription>登录会话将强制绑定角色权限与只追加审计日志</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">登录账号</label>
                <Input id="login-username" {...form.register("username")} placeholder="editor_zhang" />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  <span className="inline-flex items-center gap-1">
                    <Lock className="h-3.5 w-3.5" /> 登录密码
                  </span>
                </label>
                <Input id="login-password" type="password" {...form.register("password")} />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  <span className="inline-flex items-center gap-1">
                    <KeyRound className="h-3.5 w-3.5" /> 6 位动态口令（2FA / TOTP）
                  </span>
                </label>
                <Input id="login-totp" maxLength={6} className="font-mono tracking-[0.25em]" {...form.register("totpCode")} />
              </div>
              {error && (
                <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  {error}
                </div>
              )}
              <Button id="login-submit" type="submit" className="w-full" size="lg" disabled={submitting}>
                {submitting ? "正在核验身份与 2FA..." : "安全登录工作台"}
                <ArrowRight className="h-4 w-4" />
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

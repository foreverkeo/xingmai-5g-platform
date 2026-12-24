"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Zap, AlertTriangle, Bot, UserCheck, LogOut, Activity } from "lucide-react";
import { apiFetch } from "@/lib/utils";
import { Button } from "@/components/ui/button";

const DEMO_USERS = [
  { username: "editor_zhang", label: "张编辑", role: "GOV_EDITOR", home: "/gov/compose" },
  { username: "reviewer_chen", label: "陈处长(复审)", role: "GOV_REVIEWER", home: "/gov/approvals" },
  { username: "approver_wang", label: "王主任(终审)", role: "GOV_APPROVER", home: "/gov/approvals" },
  { username: "ops_li", label: "李工(运维)", role: "OPS_ADMIN", home: "/ops/monitor" },
  { username: "sec_zhao", label: "赵科(保密)", role: "SEC_ADMIN", home: "/ops/security" },
  { username: "auditor_sun", label: "孙审计", role: "AUDITOR", home: "/gov/reports" },
];

export function SandboxBar({
  currentUser,
  variant = "light",
}: {
  currentUser: { username: string; realName: string; role: string } | null;
  variant?: "light" | "dark";
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: "info" | "warn" | "ok" } | null>(null);
  const [burstProgress, setBurstProgress] = useState<number | null>(null);

  useEffect(() => {
    const es = new EventSource("/api/internal/events/stream");
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "BATCH_PROGRESS") {
          setBurstProgress(msg.payload.progress);
          setNotice({
            text: `四网并发压测进度 ${msg.payload.progress}% · 已送达 ${(msg.payload.delivered ?? 0).toLocaleString()} 条`,
            tone: msg.payload.progress >= 100 ? "ok" : "info",
          });
          if (msg.payload.progress >= 100) {
            setTimeout(() => setBurstProgress(null), 4000);
          }
        } else if (msg.type === "CARRIER_ALERT") {
          setNotice({
            text: msg.payload.message,
            tone: msg.payload.level === "CRITICAL" ? "warn" : "ok",
          });
        } else if (msg.type === "RPA_HITL_REQUIRED") {
          setNotice({
            text: `Playwright Agent 已挂起等待人工接管 (${msg.payload.jobId.slice(-6)})，请前往「浏览器接管台」处理`,
            tone: "warn",
          });
        }
      } catch {
        // ignore parse error
      }
    };
    return () => es.close();
  }, []);

  async function runBurst40k() {
    setBusy("burst");
    setBurstProgress(5);
    try {
      const res = await apiFetch("/api/internal/sandbox/burst-40k", { method: "POST" });
      setNotice({
        text: `40,000 条四网模拟完成！耗时 ${res.elapsedMs}ms (${res.tps.toLocaleString()}/s)，综合成功率 ${(res.adjustedSuccessRate * 100).toFixed(2)}%`,
        tone: "ok",
      });
      router.refresh();
    } catch (e: any) {
      setNotice({ text: e.message, tone: "warn" });
    } finally {
      setBusy(null);
    }
  }

  async function runFaultCmcc() {
    setBusy("fault");
    try {
      await apiFetch("/api/internal/sandbox/fault-cmcc", { method: "POST" });
    } catch (e: any) {
      setNotice({ text: e.message, tone: "warn" });
    } finally {
      setBusy(null);
    }
  }

  async function runTriggerHitl() {
    setBusy("hitl");
    try {
      const res = await apiFetch("/api/internal/sandbox/trigger-hitl", { method: "POST" });
      setNotice({
        text: `已启动真实 Playwright Chrome 任务 ${res.jobId.slice(-6)} 并挂起截图等待人工接管`,
        tone: "warn",
      });
    } catch (e: any) {
      setNotice({ text: e.message, tone: "warn" });
    } finally {
      setBusy(null);
    }
  }

  async function switchRole(username: string, home: string) {
    setBusy("switch");
    try {
      await apiFetch("/api/internal/auth/quick-switch", {
        method: "POST",
        body: JSON.stringify({ username }),
      });
      window.location.href = home;
    } catch (e: any) {
      setNotice({ text: e.message, tone: "warn" });
    } finally {
      setBusy(null);
    }
  }

  async function logout() {
    await apiFetch("/api/internal/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }

  const isDark = variant === "dark";

  return (
    <div className="flex flex-col items-end gap-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span
          className={
            isDark
              ? "mr-1 inline-flex items-center gap-1 rounded-full bg-teal-950 px-2 py-0.5 text-[11px] text-teal-300 border border-teal-800"
              : "mr-1 inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] text-amber-800 border border-amber-200"
          }
        >
          <Activity className="h-3 w-3" /> 演示沙箱
        </span>
        <Button size="sm" variant={isDark ? "teal" : "outline"} onClick={runBurst40k} disabled={busy !== null}>
          <Zap className="h-3.5 w-3.5" /> 4万条并发压测
        </Button>
        <Button size="sm" variant={isDark ? "secondary" : "outline"} onClick={runFaultCmcc} disabled={busy !== null}>
          <AlertTriangle className="h-3.5 w-3.5 text-amber-600" /> 移动故障切备
        </Button>
        <Button size="sm" variant={isDark ? "secondary" : "outline"} onClick={runTriggerHitl} disabled={busy !== null}>
          <Bot className="h-3.5 w-3.5 text-sky-600" /> 触发Agent接管
        </Button>
        {currentUser && (
          <div className="ml-1 flex items-center gap-1 rounded-md border px-2 py-1 text-xs">
            <UserCheck className="h-3.5 w-3.5 text-teal-600" />
            <select
              aria-label="切换演示角色"
              className={
                isDark
                  ? "bg-transparent text-xs text-slate-100 outline-none"
                  : "bg-transparent text-xs text-slate-800 outline-none"
              }
              value={currentUser.username}
              onChange={(e) => {
                const target = DEMO_USERS.find((u) => u.username === e.target.value);
                if (target) switchRole(target.username, target.home);
              }}
            >
              {DEMO_USERS.map((u) => (
                <option key={u.username} value={u.username} className="text-slate-900">
                  {u.label} ({u.role})
                </option>
              ))}
            </select>
            <button type="button" onClick={logout} title="退出登录" className="ml-1 text-muted-foreground hover:text-destructive">
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      {(notice || burstProgress !== null) && (
        <div
          className={
            notice?.tone === "warn"
              ? "rounded-md border border-amber-300 bg-amber-50 px-3 py-1 text-[11px] font-medium text-amber-900 shadow-sm"
              : notice?.tone === "ok"
              ? "rounded-md border border-emerald-300 bg-emerald-50 px-3 py-1 text-[11px] font-medium text-emerald-900 shadow-sm"
              : "rounded-md border border-sky-200 bg-sky-50 px-3 py-1 text-[11px] font-medium text-sky-900 shadow-sm"
          }
        >
          {notice?.text}
        </div>
      )}
    </div>
  );
}

"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import {
  FileEdit,
  ShieldCheck,
  BarChart3,
  Award,
  Activity,
  Network,
  Bot,
  FileCheck2,
  Lock,
  ExternalLink,
} from "lucide-react";
import { cn, apiFetch } from "@/lib/utils";
import { SandboxBar } from "@/components/sandbox-bar/SandboxBar";

const GOV_NAV = [
  { href: "/gov/compose", label: "期次编发", sub: "G1 三步极简", icon: FileEdit },
  { href: "/gov/approvals", label: "三审三校", sub: "G2 冷静期熔断", icon: ShieldCheck },
  { href: "/gov/reports", label: "融合报表", sub: "G3 漏斗与溯源", icon: BarChart3 },
  { href: "/gov/brand", label: "品牌菜单", sub: "G4 3×4 预览", icon: Award },
];

const OPS_NAV = [
  { href: "/ops/monitor", label: "四网监控", sub: "O1 速率与切流", icon: Activity },
  { href: "/ops/channels", label: "通道与画像", sub: "O2 MNP/死号池", icon: Network },
  { href: "/ops/browser-console", label: "浏览器接管", sub: "O3 Mode 4 HITL", icon: Bot },
  { href: "/ops/chatbot-filing", label: "四网报备", sub: "O4 并行追踪", icon: FileCheck2 },
  { href: "/ops/security", label: "安全与审计", sub: "O5 防篡改日志", icon: Lock },
];

export function WorkspaceShell({
  area,
  title,
  subtitle,
  children,
}: {
  area: "gov" | "ops";
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [user, setUser] = useState<{ username: string; realName: string; role: string } | null>(null);

  useEffect(() => {
    apiFetch("/api/internal/auth/me")
      .then((res) => setUser(res.user))
      .catch(() => {});
  }, []);

  const isOps = area === "ops";
  const nav = isOps ? OPS_NAV : GOV_NAV;

  return (
    <div className={cn("flex min-h-screen flex-col", isOps ? "bg-slate-950 text-slate-100" : "bg-slate-50 text-slate-900")}>
      <header
        className={cn(
          "sticky top-0 z-40 border-b px-5 py-2.5",
          isOps ? "border-slate-800 bg-slate-900/95 backdrop-blur" : "border-slate-200 bg-white/95 backdrop-blur"
        )}
      >
        <div className="mx-auto flex max-w-[1480px] flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <img src="/images/pasb-logo.svg" alt="星脉5G" className="h-9 w-9 rounded-lg shadow-sm" />
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold tracking-tight">
                  {isOps ? "星脉运维中台（NOC）" : "《平安时报》政务融媒工作台"}
                </span>
                <span
                  className={cn(
                    "rounded px-1.5 py-0.5 text-[10px] font-semibold",
                    isOps ? "bg-teal-900/80 text-teal-300" : "bg-gov-navy text-white"
                  )}
                >
                  {isOps ? "OPS" : "GOV"}
                </span>
              </div>
              <p className={cn("text-[11px]", isOps ? "text-slate-400" : "text-slate-500")}>
                浙江省公安厅新闻中心 · 5G 消息融合云通信平台
              </p>
            </div>
            <nav className="ml-4 hidden items-center gap-1 lg:flex">
              {nav.map((item) => {
                const Icon = item.icon;
                const active = pathname.startsWith(item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={cn(
                      "flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors",
                      active
                        ? isOps
                          ? "bg-teal-600 text-white"
                          : "bg-gov-navy text-white"
                        : isOps
                        ? "text-slate-300 hover:bg-slate-800 hover:text-white"
                        : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
              <a
                href="/docs"
                target="_blank"
                rel="noreferrer"
                className={cn(
                  "ml-1 flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px]",
                  isOps ? "text-slate-400 hover:text-teal-300" : "text-slate-500 hover:text-gov-navy"
                )}
              >
                OpenAPI <ExternalLink className="h-3 w-3" />
              </a>
            </nav>
          </div>
          <SandboxBar currentUser={user} variant={isOps ? "dark" : "light"} />
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1480px] flex-1 px-5 py-5">
        <div className="mb-4 flex items-end justify-between">
          <div>
            <h1 className="text-xl font-bold tracking-tight">{title}</h1>
            {subtitle && <p className={cn("mt-0.5 text-xs", isOps ? "text-slate-400" : "text-slate-500")}>{subtitle}</p>}
          </div>
        </div>
        {children}
      </main>
    </div>
  );
}

"use client";

import { useState } from "react";
import { Sun, Moon, ChevronUp, ShieldCheck, PlayCircle, MessageSquare, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import type { MessageFormat } from "@xingmai/shared-types";

export interface MenuEntry {
  displayText: string;
  action?: { type: string; url?: string; phoneNumber?: string };
  subEntries?: Array<{ displayText: string; action: { type: string; url?: string; phoneNumber?: string } }>;
}

const DEFAULT_MENU: MenuEntry[] = [
  {
    displayText: "平安资讯",
    subEntries: [
      { displayText: "最新一期", action: { type: "urlAction" } },
      { displayText: "反诈预警", action: { type: "urlAction" } },
      { displayText: "警务动态", action: { type: "urlAction" } },
      { displayText: "往期回顾", action: { type: "urlAction" } },
    ],
  },
  {
    displayText: "便民服务",
    subEntries: [
      { displayText: "政务公开", action: { type: "urlAction" } },
      { displayText: "户政指引", action: { type: "urlAction" } },
      { displayText: "交管服务", action: { type: "urlAction" } },
      { displayText: "互动咨询", action: { type: "reply" } },
    ],
  },
  {
    displayText: "联系我们",
    subEntries: [
      { displayText: "报社官网", action: { type: "urlAction" } },
      { displayText: "线索投稿", action: { type: "reply" } },
      { displayText: "报警求助", action: { type: "dialerAction" } },
      { displayText: "反诈热线", action: { type: "dialerAction" } },
    ],
  },
];

export function PhonePreviewer({
  title,
  summary,
  coverMediaUrl = "/images/pasb-cover-01.svg",
  smsFallbackText,
  targetUrl = "https://pasb.gat.zj.gov.cn",
  shortUrl,
  menuEntries = DEFAULT_MENU,
  brandName = "浙江省公安厅新闻中心",
  buttons = ["阅读全文", "反诈热线"],
  compact = false,
}: {
  title: string;
  summary: string;
  coverMediaUrl?: string;
  smsFallbackText: string;
  targetUrl?: string;
  shortUrl?: string | null;
  menuEntries?: MenuEntry[];
  brandName?: string;
  buttons?: string[];
  compact?: boolean;
}) {
  const [mode, setMode] = useState<MessageFormat>("RCS_5G");
  const [dark, setDark] = useState(false);
  const [openMenuIdx, setOpenMenuIdx] = useState<number | null>(null);

  const modes: Array<{ key: MessageFormat; label: string }> = [
    { key: "RCS_5G", label: "5G 卡片" },
    { key: "AIM_YUEXIN", label: "5G 阅信" },
    { key: "VMS_VIDEO", label: "视频短信" },
    { key: "SMS_TEXT", label: "传统短信" },
  ];

  const smsDisplay = shortUrl && !smsFallbackText.includes(shortUrl)
    ? `${smsFallbackText}${shortUrl}`
    : smsFallbackText;

  return (
    <div className="flex flex-col items-center">
      {/* 顶部模式切换 + 深浅模式 */}
      <div className="mb-3 flex w-full max-w-[340px] items-center justify-between gap-2">
        <div className="flex flex-1 rounded-lg border bg-muted p-0.5">
          {modes.map((m) => (
            <button
              key={m.key}
              type="button"
              onClick={() => setMode(m.key)}
              className={cn(
                "flex-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition-all",
                mode === m.key
                  ? "bg-primary text-primary-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              {m.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setDark((d) => !d)}
          title="切换手机深浅模式"
          className="rounded-lg border bg-background p-1.5 text-muted-foreground transition-colors hover:text-foreground"
        >
          {dark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
        </button>
      </div>

      {/* 手机机身 */}
      <div
        className={cn(
          "relative flex w-full max-w-[320px] flex-col overflow-hidden rounded-[34px] border-[6px] border-slate-800 shadow-xl",
          compact ? "h-[520px]" : "h-[600px]",
          dark ? "bg-slate-950 text-slate-100" : "bg-slate-100 text-slate-900"
        )}
      >
        {/* 状态栏与刘海 */}
        <div
          className={cn(
            "flex items-center justify-between px-5 pb-2 pt-2.5 text-[11px] font-semibold",
            dark ? "bg-slate-900" : "bg-white"
          )}
        >
          <span>09:41</span>
          <div className="h-4 w-20 rounded-full bg-slate-800" />
          <span className="text-[10px] text-teal-600">5G</span>
        </div>

        {/* 政务认证头部 */}
        <div
          className={cn(
            "flex items-center gap-2.5 border-b px-4 py-2.5",
            dark ? "border-slate-800 bg-slate-900" : "border-slate-200 bg-white"
          )}
        >
          <img src="/images/pasb-logo.svg" alt="平安时报" className="h-8 w-8 rounded-lg object-cover" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1">
              <span className="truncate text-xs font-semibold">{brandName}</span>
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-amber-500" />
            </div>
            <div className="text-[10px] text-muted-foreground">
              {mode === "RCS_5G" && "官方 5G 消息认证号 · UP 2.4"}
              {mode === "AIM_YUEXIN" && "5G 阅信 · 手机厂商智能解析"}
              {mode === "VMS_VIDEO" && "5G 视信 · 高清视频彩信"}
              {mode === "SMS_TEXT" && "106805719999 · 传统文本短信"}
            </div>
          </div>
        </div>

        {/* 消息内容区 */}
        <div className="flex-1 overflow-y-auto p-3.5" onClick={() => setOpenMenuIdx(null)}>
          <div className="mb-3 text-center text-[10px] text-muted-foreground">今天 09:40</div>

          {mode === "RCS_5G" && (
            <div
              className={cn(
                "overflow-hidden rounded-2xl border shadow-sm",
                dark ? "border-slate-800 bg-slate-900" : "border-slate-200 bg-white"
              )}
            >
              <img src={coverMediaUrl} alt="封面图" className="h-36 w-full object-cover" />
              <div className="p-3.5">
                <h4 className="text-sm font-bold leading-snug">{title || "平安时报本期标题"}</h4>
                <p
                  className={cn(
                    "mt-2 line-clamp-4 text-xs leading-relaxed",
                    dark ? "text-slate-300" : "text-slate-600"
                  )}
                >
                  {summary || "浙江省公安厅新闻中心权威发布。"}
                </p>
                <div className="mt-3 flex flex-col gap-1.5 border-t pt-2.5 dark:border-slate-800">
                  {buttons.map((btn, i) => (
                    <div
                      key={i}
                      className={cn(
                        "rounded-lg py-1.5 text-center text-xs font-medium",
                        i === 0
                          ? "bg-gov-navy text-white"
                          : dark
                          ? "bg-slate-800 text-sky-300"
                          : "bg-sky-50 text-gov-navy"
                      )}
                    >
                      {btn}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {mode === "AIM_YUEXIN" && (
            <div
              className={cn(
                "overflow-hidden rounded-2xl border shadow-sm",
                dark ? "border-teal-900 bg-slate-900" : "border-teal-200 bg-white"
              )}
            >
              <div className="flex items-center justify-between bg-teal-600 px-3 py-1.5 text-[10px] font-medium text-white">
                <span className="flex items-center gap-1">
                  <Sparkles className="h-3 w-3" /> 厂商级 5G 阅信卡片已解析
                </span>
                <span>华为/小米/OV</span>
              </div>
              <img src={coverMediaUrl} alt="阅信头图" className="h-28 w-full object-cover" />
              <div className="p-3">
                <div className="text-xs font-bold">{title}</div>
                <p className={cn("mt-1.5 text-[11px] leading-relaxed", dark ? "text-slate-300" : "text-slate-600")}>
                  {summary.slice(0, 72)}...
                </p>
                <div className="mt-2.5 flex items-center justify-between rounded-md bg-teal-50 px-2.5 py-1.5 text-[11px] font-medium text-teal-800">
                  <span>点击查看电子报详情</span>
                  <span>→</span>
                </div>
              </div>
            </div>
          )}

          {mode === "VMS_VIDEO" && (
            <div
              className={cn(
                "overflow-hidden rounded-2xl border shadow-sm",
                dark ? "border-slate-800 bg-slate-900" : "border-slate-200 bg-white"
              )}
            >
              <div className="relative">
                <img src={coverMediaUrl} alt="视频封面" className="h-40 w-full object-cover brightness-75" />
                <div className="absolute inset-0 flex flex-col items-center justify-center text-white">
                  <PlayCircle className="h-12 w-12 drop-shadow" />
                  <span className="mt-1 rounded bg-black/50 px-2 py-0.5 text-[10px]">01:15 · 1.4MB 视信</span>
                </div>
              </div>
              <div className="p-3">
                <div className="text-xs font-bold">{title}</div>
                <p className={cn("mt-1 text-[11px]", dark ? "text-slate-300" : "text-slate-600")}>
                  重大宣传视觉增强型回落通道（MODE_B），免流量播放高清宣传片。
                </p>
              </div>
            </div>
          )}

          {mode === "SMS_TEXT" && (
            <div className="space-y-2">
              <div
                className={cn(
                  "max-w-[92%] rounded-2xl rounded-tl-sm border p-3 text-xs leading-relaxed shadow-sm",
                  dark ? "border-slate-700 bg-slate-800 text-slate-100" : "border-slate-200 bg-white text-slate-800"
                )}
              >
                <div className="mb-1 flex items-center gap-1 text-[10px] text-muted-foreground">
                  <MessageSquare className="h-3 w-3" /> 传统兜底短信（硬锁 ≤70 字）
                </div>
                <p className="break-all">{smsDisplay}</p>
                <div className="mt-2 border-t pt-1 text-[10px] text-sky-600 dark:border-slate-700">
                  字数：{Array.from(smsDisplay).length} / 70 · 单条无拆分
                </div>
              </div>
              <div className="text-[10px] text-muted-foreground">目标跳转：{targetUrl}</div>
            </div>
          )}
        </div>

        {/* 底部 UP 2.4 3x4 固定菜单栏 */}
        <div
          className={cn(
            "relative border-t px-1 py-1.5",
            dark ? "border-slate-800 bg-slate-900" : "border-slate-200 bg-white"
          )}
        >
          {openMenuIdx !== null && menuEntries[openMenuIdx]?.subEntries && (
            <div
              className={cn(
                "absolute bottom-12 z-20 min-w-[96px] overflow-hidden rounded-lg border shadow-lg",
                dark ? "border-slate-700 bg-slate-800" : "border-slate-200 bg-white"
              )}
              style={{
                left: `${Math.min(64, openMenuIdx * 33 + 2)}%`,
              }}
            >
              {menuEntries[openMenuIdx].subEntries!.map((sub, sIdx) => (
                <div
                  key={sIdx}
                  className={cn(
                    "cursor-pointer border-b px-3 py-2 text-center text-[11px] last:border-b-0",
                    dark ? "border-slate-700 hover:bg-slate-700" : "border-slate-100 hover:bg-slate-50"
                  )}
                  onClick={() => setOpenMenuIdx(null)}
                >
                  {sub.displayText}
                </div>
              ))}
            </div>
          )}
          <div className="grid grid-cols-3 divide-x dark:divide-slate-800">
            {menuEntries.slice(0, 3).map((entry, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => setOpenMenuIdx(openMenuIdx === idx ? null : idx)}
                className="flex items-center justify-center gap-0.5 py-1.5 text-[11px] font-medium hover:text-primary"
              >
                {entry.subEntries?.length ? <ChevronUp className="h-3 w-3 text-muted-foreground" /> : null}
                <span>{entry.displayText}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

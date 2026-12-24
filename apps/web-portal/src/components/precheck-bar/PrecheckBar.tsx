"use client";

import { CheckCircle2, XCircle, RefreshCw } from "lucide-react";
import type { PrecheckSnapshot } from "@xingmai/shared-types";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function PrecheckBar({
  precheck,
  onRecheck,
  checking = false,
}: {
  precheck: PrecheckSnapshot | null;
  onRecheck?: () => void;
  checking?: boolean;
}) {
  const items = precheck?.items ?? [];

  return (
    <div className="sticky bottom-0 z-30 border-t bg-white/95 px-4 py-2.5 shadow-[0_-4px_12px_rgba(15,23,42,0.06)] backdrop-blur">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={cn(
              "mr-1 rounded-md px-2 py-0.5 text-xs font-semibold",
              precheck?.allPassed
                ? "bg-emerald-100 text-emerald-800"
                : "bg-red-100 text-red-800"
            )}
          >
            {precheck?.allPassed ? "护栏 6：6 项体检全绿" : "护栏 6：存在阻断红灯"}
          </span>
          {items.map((item) => (
            <div
              key={item.key}
              title={item.detail}
              className={cn(
                "flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium",
                item.passed
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                  : "border-red-300 bg-red-50 text-red-700"
              )}
            >
              {item.passed ? (
                <CheckCircle2 className="h-3 w-3 shrink-0" />
              ) : (
                <XCircle className="h-3 w-3 shrink-0" />
              )}
              <span>{item.label}</span>
            </div>
          ))}
        </div>
        {onRecheck && (
          <Button variant="outline" size="sm" onClick={onRecheck} disabled={checking}>
            <RefreshCw className={cn("h-3.5 w-3.5", checking && "animate-spin")} />
            重新体检
          </Button>
        )}
      </div>
    </div>
  );
}

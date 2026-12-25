import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatPct(ratio: number, digits = 2): string {
  return `${(ratio * 100).toFixed(digits)}%`;
}

export function formatNum(n: number): string {
  return n.toLocaleString("zh-CN");
}

export async function apiFetch<T = any>(url: string, init?: RequestInit): Promise<T> {
  const isFormData = typeof FormData !== "undefined" && init?.body instanceof FormData;
  const res = await fetch(url, {
    credentials: "include",
    ...init,
    headers: {
      ...(init?.body && !isFormData ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { message: text };
  }
  if (!res.ok) {
    const err = new Error(data?.message || data?.error || `请求失败 (${res.status})`) as Error & {
      status?: number;
      code?: string;
      guardrail?: string;
    };
    err.status = res.status;
    err.code = data?.error;
    err.guardrail = data?.guardrail;
    throw err;
  }
  return data as T;
}

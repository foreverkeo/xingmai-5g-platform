import { NextResponse, type NextRequest } from "next/server";

const GOV_ROLES = new Set(["GOV_EDITOR", "GOV_REVIEWER", "GOV_APPROVER"]);
const OPS_ROLES = new Set(["OPS_ADMIN", "SEC_ADMIN"]);

/**
 * 护栏 7：服务端路由守卫，强制隔离 /gov 与 /ops 角色权限
 */
export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const session = req.cookies.get("xm_session")?.value;
  const role = req.cookies.get("xm_role")?.value ?? "";

  if (pathname.startsWith("/gov") || pathname.startsWith("/ops")) {
    if (!session || !role) {
      const loginUrl = new URL("/login", req.url);
      loginUrl.searchParams.set("next", pathname);
      return NextResponse.redirect(loginUrl);
    }

    if (pathname.startsWith("/ops")) {
      // GOV_* 严禁进入 /ops/*
      if (GOV_ROLES.has(role)) {
        return new NextResponse(
          `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"/><title>403 权限隔离拦截</title></head><body style="font-family:sans-serif;padding:48px;background:#f8fafc;color:#0f172a"><h1>403 禁止访问（护栏 7 最小权限物理隔离）</h1><p>当前账号角色 <strong>${role}</strong> 属于政务编发端，无权访问星脉运维中台 <code>${pathname}</code>。</p><p><a href="/gov/compose" style="color:#0b2e59">返回政务编发端</a></p></body></html>`,
          { status: 403, headers: { "Content-Type": "text/html; charset=utf-8" } }
        );
      }
      // 审计员仅允许进入只读安全审计页
      if (role === "AUDITOR" && !pathname.startsWith("/ops/security")) {
        return NextResponse.redirect(new URL("/ops/security", req.url));
      }
    }

    if (pathname.startsWith("/gov")) {
      if (OPS_ROLES.has(role)) {
        return NextResponse.redirect(new URL("/ops/monitor", req.url));
      }
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/gov/:path*", "/ops/:path*"],
};

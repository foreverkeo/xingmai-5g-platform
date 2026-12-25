"use client";

import { useEffect, useState } from "react";
import { ArrowLeftRight, Unlock, Activity, Save, RefreshCw, Send } from "lucide-react";
import { WorkspaceShell } from "@/components/layout/WorkspaceShell";
import { EChart } from "@/components/charts/EChart";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Input } from "@/components/ui/primitives";
import { apiFetch, cn } from "@/lib/utils";

interface Huiwang5gStatus {
  configured: boolean;
  enabled: boolean;
  source: "db" | "env" | "none";
  gatewayUrl: string;
  userNameMasked: string;
  signName: string;
  extcode: string;
  autoRenew: boolean;
  callbackTemplateUrl: string;
  callbackReportUrl: string;
  callbackUpstreamUrl: string;
  recentUpstream?: Array<{
    mobileMask: string;
    content: string;
    destId?: string;
    receiveTime?: string;
    isUnsubscribe?: boolean;
    loggedAt?: string;
  }>;
  probe?: {
    healthy: boolean;
    balance?: number;
    rttMs?: number;
    error?: string;
  };
}

interface ZhixunStatus {
  configured: boolean;
  enabled: boolean;
  source: "db" | "env" | "none";
  endpointUrl: string;
  appkeyMasked: string;
  appcode: string;
  extend: string;
  callbackReportUrl: string;
  callbackMoUrl: string;
  probe?: {
    healthy: boolean;
    balance?: number;
    balanceTime?: string;
    rttMs?: number;
    error?: string;
  };
}

export default function OpsChannelsPage() {
  const [channels, setChannels] = useState<any[]>([]);
  const [profiles, setProfiles] = useState<any[]>([]);
  const [quarantine, setQuarantine] = useState<any[]>([]);
  const [mnp, setMnp] = useState<any[]>([]);

  const [huiwang, setHuiwang] = useState<Huiwang5gStatus | null>(null);
  const [hwGateway, setHwGateway] = useState("http://121.37.9.66:8001/sms");
  const [hwUser, setHwUser] = useState("");
  const [hwPass, setHwPass] = useState("");
  const [hwSign, setHwSign] = useState("【浙江省公安厅新闻中心】");
  const [hwExtcode, setHwExtcode] = useState("");
  const [hwAutoRenew, setHwAutoRenew] = useState(false);
  const [hwEnabled, setHwEnabled] = useState(false);
  const [hwTestMobile, setHwTestMobile] = useState("");
  const [hwTestContent, setHwTestContent] = useState("星脉5G消息CSP网关连通性测试，请回复1验收上行");
  const [hwBusy, setHwBusy] = useState<string | null>(null);
  const [hwMsg, setHwMsg] = useState<{ text: string; tone: "ok" | "err" } | null>(null);

  const [zhixun, setZhixun] = useState<ZhixunStatus | null>(null);
  const [zxEndpoint, setZxEndpoint] = useState("http://116.62.175.109:9090");
  const [zxAppkey, setZxAppkey] = useState("");
  const [zxAppcode, setZxAppcode] = useState("");
  const [zxAppsecret, setZxAppsecret] = useState("");
  const [zxExtend, setZxExtend] = useState("");
  const [zxEnabled, setZxEnabled] = useState(false);
  const [zxTestMobile, setZxTestMobile] = useState("");
  const [zxTestMsg, setZxTestMsg] = useState("【测试】星脉5G平台短信通道连通性测试");
  const [zxBusy, setZxBusy] = useState<string | null>(null);
  const [zxMsg, setZxMsg] = useState<{ text: string; tone: "ok" | "err" } | null>(null);

  async function refresh() {
    const [ch, pr, qu, mn, hw, zx] = await Promise.all([
      apiFetch<any[]>("/api/internal/ops/channels"),
      apiFetch<any[]>("/api/internal/ops/profiles/stats"),
      apiFetch<any[]>("/api/internal/ops/quarantine"),
      apiFetch<any[]>("/api/internal/ops/mnp"),
      apiFetch<Huiwang5gStatus>("/api/internal/ops/huiwang5g/status"),
      apiFetch<ZhixunStatus>("/api/internal/ops/zhixun/status"),
    ]);
    setChannels(ch);
    setProfiles(pr);
    setQuarantine(qu);
    setMnp(mn);
    setHuiwang(hw);
    setHwGateway(hw.gatewayUrl || "http://121.37.9.66:8001/sms");
    setHwSign(hw.signName || "【浙江省公安厅新闻中心】");
    setHwExtcode(hw.extcode || "");
    setHwAutoRenew(Boolean(hw.autoRenew));
    setHwEnabled(Boolean(hw.enabled));
    setZhixun(zx);
    setZxEndpoint(zx.endpointUrl || "http://116.62.175.109:9090");
    setZxAppcode(zx.appcode || "");
    setZxExtend(zx.extend || "");
    setZxEnabled(Boolean(zx.enabled));
  }

  useEffect(() => {
    refresh().catch(() => {});
  }, []);

  async function toggleChannel(id: string) {
    await apiFetch(`/api/internal/ops/channels/${id}/switch`, { method: "POST" });
    await refresh();
  }

  async function releaseNumber(hash: string) {
    await apiFetch(`/api/internal/ops/quarantine/${hash}/release`, { method: "POST" });
    await refresh();
  }

  async function saveHuiwangConfig() {
    setHwBusy("save");
    setHwMsg(null);
    try {
      const updated = await apiFetch<Huiwang5gStatus>("/api/internal/ops/huiwang5g/config", {
        method: "PUT",
        body: JSON.stringify({
          gatewayUrl: hwGateway,
          userName: hwUser || undefined,
          password: hwPass || undefined,
          signName: hwSign,
          extcode: hwExtcode,
          autoRenew: hwAutoRenew,
          enabled: hwEnabled,
        }),
      });
      setHuiwang(updated);
      setHwUser("");
      setHwPass("");
      setHwMsg({ text: "汇网 5G CSP 凭据已使用 AES-128-GCM 加密保存。", tone: "ok" });
      await refresh();
    } catch (e: any) {
      setHwMsg({ text: e.message, tone: "err" });
    } finally {
      setHwBusy(null);
    }
  }

  async function probeHuiwang() {
    setHwBusy("probe");
    setHwMsg(null);
    try {
      const status = await apiFetch<Huiwang5gStatus>("/api/internal/ops/huiwang5g/status?probe=1");
      setHuiwang(status);
      if (!status.configured) {
        setHwMsg({ text: "尚未配置汇网 5G CSP 凭据，请先填写并保存。", tone: "err" });
      } else if (status.probe?.healthy) {
        setHwMsg({
          text: `连通正常（${status.probe.rttMs ?? 0}ms），当前 5G CSP 余额：${status.probe.balance ?? 0} 条`,
          tone: "ok",
        });
      } else {
        setHwMsg({ text: `连通检测失败：${status.probe?.error ?? "未知错误"}`, tone: "err" });
      }
      await refresh();
    } catch (e: any) {
      setHwMsg({ text: e.message, tone: "err" });
    } finally {
      setHwBusy(null);
    }
  }

  async function pullHuiwangReports() {
    setHwBusy("reports");
    setHwMsg(null);
    try {
      const res = await apiFetch<{ total: number; matched: number; delivered: number }>(
        "/api/internal/ops/huiwang5g/pull-reports",
        { method: "POST" }
      );
      setHwMsg({
        text: `已拉取 5G 回执 ${res.total} 条（匹配子单 ${res.matched} 条，锁定送达 ${res.delivered} 条）`,
        tone: "ok",
      });
    } catch (e: any) {
      setHwMsg({ text: e.message, tone: "err" });
    } finally {
      setHwBusy(null);
    }
  }

  async function pullHuiwangUpstream() {
    setHwBusy("upstream");
    setHwMsg(null);
    try {
      const res = await apiFetch<{ total: number; unsubscribed: number }>(
        "/api/internal/ops/huiwang5g/pull-upstream",
        { method: "POST" }
      );
      setHwMsg({
        text: `已拉取上行 MO ${res.total} 条（自动加黑 TD 退订 ${res.unsubscribed} 条）`,
        tone: "ok",
      });
      await refresh();
    } catch (e: any) {
      setHwMsg({ text: e.message, tone: "err" });
    } finally {
      setHwBusy(null);
    }
  }

  async function sendHuiwangTestPlainText() {
    setHwBusy("test");
    setHwMsg(null);
    try {
      const res = await apiFetch<{ ok: boolean; msgId: string; mobileMask: string }>(
        "/api/internal/ops/huiwang5g/test-plaintext",
        {
          method: "POST",
          body: JSON.stringify({ mobile: hwTestMobile, content: hwTestContent }),
        }
      );
      setHwMsg({
        text: `5G 文本测试已提交至 ${res.mobileMask}，汇网 msgId=${res.msgId}`,
        tone: "ok",
      });
    } catch (e: any) {
      setHwMsg({ text: e.message, tone: "err" });
    } finally {
      setHwBusy(null);
    }
  }

  async function saveZhixunConfig() {
    setZxBusy("save");
    setZxMsg(null);
    try {
      const updated = await apiFetch<ZhixunStatus>("/api/internal/ops/zhixun/config", {
        method: "PUT",
        body: JSON.stringify({
          endpointUrl: zxEndpoint,
          appkey: zxAppkey || undefined,
          appcode: zxAppcode,
          appsecret: zxAppsecret || undefined,
          extend: zxExtend,
          enabled: zxEnabled,
        }),
      });
      setZhixun(updated);
      setZxAppkey("");
      setZxAppsecret("");
      setZxMsg({ text: "智讯通道凭据已使用 AES-128-GCM 加密保存。", tone: "ok" });
      await refresh();
    } catch (e: any) {
      setZxMsg({ text: e.message, tone: "err" });
    } finally {
      setZxBusy(null);
    }
  }

  async function probeZhixun() {
    setZxBusy("probe");
    setZxMsg(null);
    try {
      const status = await apiFetch<ZhixunStatus>("/api/internal/ops/zhixun/status?probe=1");
      setZhixun(status);
      if (!status.configured) {
        setZxMsg({ text: "尚未配置智讯 API 凭据，请先填写并保存。", tone: "err" });
      } else if (status.probe?.healthy) {
        setZxMsg({
          text: `连通正常（${status.probe.rttMs ?? 0}ms），当前短信余额：${status.probe.balance ?? 0} 条`,
          tone: "ok",
        });
      } else {
        setZxMsg({ text: `连通检测失败：${status.probe?.error ?? "未知错误"}`, tone: "err" });
      }
      await refresh();
    } catch (e: any) {
      setZxMsg({ text: e.message, tone: "err" });
    } finally {
      setZxBusy(null);
    }
  }

  async function pullZhixunReports() {
    setZxBusy("reports");
    setZxMsg(null);
    try {
      const res = await apiFetch<{ total: number; matched: number; delivered: number }>(
        "/api/internal/ops/zhixun/pull-reports",
        { method: "POST" }
      );
      setZxMsg({
        text: `已拉取状态报告 ${res.total} 条（匹配子单 ${res.matched} 条，锁定送达 ${res.delivered} 条）`,
        tone: "ok",
      });
    } catch (e: any) {
      setZxMsg({ text: e.message, tone: "err" });
    } finally {
      setZxBusy(null);
    }
  }

  async function pullZhixunMo() {
    setZxBusy("mo");
    setZxMsg(null);
    try {
      const res = await apiFetch<{ total: number; unsubscribed: number }>(
        "/api/internal/ops/zhixun/pull-mo",
        { method: "POST" }
      );
      setZxMsg({
        text: `已拉取上行回复 ${res.total} 条（自动加黑 TD 退订 ${res.unsubscribed} 条）`,
        tone: "ok",
      });
    } catch (e: any) {
      setZxMsg({ text: e.message, tone: "err" });
    } finally {
      setZxBusy(null);
    }
  }

  async function sendZhixunTestSms() {
    setZxBusy("test");
    setZxMsg(null);
    try {
      const res = await apiFetch<{ ok: boolean; uid: string; mobileMask: string }>(
        "/api/internal/ops/zhixun/test-sms",
        {
          method: "POST",
          body: JSON.stringify({ mobile: zxTestMobile, msg: zxTestMsg }),
        }
      );
      setZxMsg({
        text: `测试短信已提交至 ${res.mobileMask}，智讯 uid=${res.uid}`,
        tone: "ok",
      });
    } catch (e: any) {
      setZxMsg({ text: e.message, tone: "err" });
    } finally {
      setZxBusy(null);
    }
  }

  const profileOption = {
    tooltip: { trigger: "item" as const },
    series: [
      {
        type: "pie" as const,
        radius: ["45%", "72%"],
        label: { color: "#e2e8f0" },
        data: profiles.map((p) => ({ name: p.level, value: p.count })),
      },
    ],
  };

  return (
    <WorkspaceShell
      area="ops"
      title="O2 · 四模通道、MNP 库、终端画像与死号隔离池"
      subtitle="管理 DIRECT_API / AGGREGATOR_API / MCP_CLIENT / BROWSER_RPA 四模南向驱动"
    >
      <Card className="border-slate-800 bg-slate-900 text-slate-100">
        <CardHeader>
          <CardTitle className="text-sm">四模南向通道配置池</CardTitle>
          <CardDescription className="text-slate-400">支持主备一键切流与权重调度</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 text-slate-400">
              <tr>
                <th className="p-2.5">通道名称</th>
                <th className="p-2.5">运营商</th>
                <th className="p-2.5">驱动模式</th>
                <th className="p-2.5">TPS 上限 / 权重</th>
                <th className="p-2.5">状态</th>
                <th className="p-2.5 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {channels.map((ch) => (
                <tr key={ch.id}>
                  <td className="p-2.5 font-medium">
                    {ch.name}
                    {ch.isBackup && <Badge variant="warning" className="ml-2">热备</Badge>}
                  </td>
                  <td className="p-2.5 font-mono">{ch.carrier}</td>
                  <td className="p-2.5"><Badge variant="info">{ch.driverMode}</Badge></td>
                  <td className="p-2.5 font-mono">{ch.maxTps} / w:{ch.weight}</td>
                  <td className="p-2.5">
                    <Badge variant={ch.healthy ? "success" : "destructive"}>{ch.healthy ? "在线" : "离线切备"}</Badge>
                  </td>
                  <td className="p-2.5 text-right">
                    <Button size="sm" variant="secondary" onClick={() => toggleChannel(ch.id)}>
                      <ArrowLeftRight className="h-3.5 w-3.5" /> {ch.healthy ? "模拟故障" : "恢复主线"}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      {/* 汇网 5G 消息 CSP 网关（路线 A · 三网统一 HTTP API） */}
      <Card className="mt-5 border-teal-800/70 bg-slate-900 text-slate-100">
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
          <div>
            <CardTitle className="flex flex-wrap items-center gap-2 text-sm">
              汇网 5G 消息 CSP 网关（路线 A · 三网统一 HTTP API）
              <Badge variant={huiwang?.configured ? (huiwang.enabled ? "success" : "warning") : "secondary"}>
                {huiwang?.configured ? (huiwang.enabled ? "已配置 · 已启用" : "已配置 · 未启用") : "待配置凭据"}
              </Badge>
            </CardTitle>
            <CardDescription className="mt-1 text-slate-400">
              对接 /api/csp/createTemplate、sendPlainText、sendMessageMass、getReport、getUpstream 与 getBalance（双层 MD5 签名 + AES-128-GCM 加密）。
              {huiwang?.userNameMasked ? ` 当前账号：${huiwang.userNameMasked}（来源：${huiwang.source}）` : ""}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" onClick={probeHuiwang} disabled={hwBusy !== null}>
              <Activity className="h-3.5 w-3.5" /> 查余额 / 测连通
            </Button>
            <Button size="sm" variant="secondary" onClick={pullHuiwangReports} disabled={hwBusy !== null || !huiwang?.configured}>
              <RefreshCw className="h-3.5 w-3.5" /> 拉取回执
            </Button>
            <Button size="sm" variant="secondary" onClick={pullHuiwangUpstream} disabled={hwBusy !== null || !huiwang?.configured}>
              <RefreshCw className="h-3.5 w-3.5" /> 拉取上行
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">网关地址（gatewayUrl）</label>
              <Input
                className="border-slate-700 bg-slate-950 font-mono text-xs text-slate-100"
                value={hwGateway}
                onChange={(e) => setHwGateway(e.target.value)}
                placeholder="http://121.37.9.66:8001/sms"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">用户账号（userName，留空保留原值）</label>
              <Input
                className="border-slate-700 bg-slate-950 font-mono text-xs text-slate-100"
                value={hwUser}
                onChange={(e) => setHwUser(e.target.value)}
                placeholder={huiwang?.userNameMasked || "汇网 CSP 账号"}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">接口密码（password，永不回显）</label>
              <Input
                type="password"
                className="border-slate-700 bg-slate-950 font-mono text-xs text-slate-100"
                value={hwPass}
                onChange={(e) => setHwPass(e.target.value)}
                placeholder={huiwang?.configured ? "留空则保留已加密密码" : "首次保存必填"}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">报备签名（须含中文【】）</label>
              <Input
                className="border-slate-700 bg-slate-950 text-xs text-slate-100"
                value={hwSign}
                onChange={(e) => setHwSign(e.target.value)}
                placeholder="【浙江省公安厅新闻中心】"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">Chatbot 优选扩展码（extcode，选填）</label>
              <Input
                className="border-slate-700 bg-slate-950 font-mono text-xs text-slate-100"
                value={hwExtcode}
                onChange={(e) => setHwExtcode(e.target.value)}
                placeholder="选填"
              />
            </div>
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div className="flex flex-col gap-1.5 text-xs text-slate-300">
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={hwAutoRenew} onChange={(e) => setHwAutoRenew(e.target.checked)} />
                  模板自动续期
                </label>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={hwEnabled} onChange={(e) => setHwEnabled(e.target.checked)} />
                  启用真实 5G 下发
                </label>
              </div>
              <Button size="sm" variant="teal" onClick={saveHuiwangConfig} disabled={hwBusy !== null}>
                <Save className="h-3.5 w-3.5" /> 保存加密配置
              </Button>
            </div>
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-[11px] text-slate-400 space-y-1">
            <div>
              模板推送地址：<code className="text-teal-400">{huiwang?.callbackTemplateUrl ?? "https://xm5g.foreverkeo.com/api/callbacks/huiwang5g/template"}</code>
            </div>
            <div>
              回执推送地址：<code className="text-teal-400">{huiwang?.callbackReportUrl ?? "https://xm5g.foreverkeo.com/api/callbacks/huiwang5g/report"}</code>
            </div>
            <div>
              上行推送地址：<code className="text-teal-400">{huiwang?.callbackUpstreamUrl ?? "https://xm5g.foreverkeo.com/api/callbacks/huiwang5g/upstream"}</code>
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-2 border-t border-slate-800 pt-3">
            <div className="w-44">
              <label className="mb-1 block text-[11px] text-slate-400">测试手机号</label>
              <Input
                className="border-slate-700 bg-slate-950 font-mono text-xs text-slate-100"
                value={hwTestMobile}
                onChange={(e) => setHwTestMobile(e.target.value)}
                placeholder="138xxxxxxxx"
              />
            </div>
            <div className="min-w-[240px] flex-1">
              <label className="mb-1 block text-[11px] text-slate-400">5G 文本测试内容（免模板，自动补【签名】）</label>
              <Input
                className="border-slate-700 bg-slate-950 text-xs text-slate-100"
                value={hwTestContent}
                onChange={(e) => setHwTestContent(e.target.value)}
              />
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={sendHuiwangTestPlainText}
              disabled={hwBusy !== null || !huiwang?.configured}
            >
              <Send className="h-3.5 w-3.5" /> 发送 5G 文本测试
            </Button>
          </div>

          {hwMsg && (
            <div
              className={cn(
                "rounded-md border px-3 py-2 text-xs",
                hwMsg.tone === "ok"
                  ? "border-emerald-700/60 bg-emerald-950/60 text-emerald-300"
                  : "border-red-700/60 bg-red-950/60 text-red-300"
              )}
            >
              {hwMsg.text}
            </div>
          )}

          {/* 近期上行 MO 记录（用于联通/移动回复“1”上架验收） */}
          <div className="border-t border-slate-800 pt-3">
            <div className="mb-2 text-[11px] font-medium text-slate-300">
              近期上行 MO 记录（用于联通 / 移动回复“1”上架验收与 TD 自动退订排查）
            </div>
            {huiwang?.recentUpstream && huiwang.recentUpstream.length > 0 ? (
              <div className="max-h-40 space-y-1.5 overflow-y-auto">
                {huiwang.recentUpstream.map((mo, idx) => (
                  <div
                    key={`${mo.mobileMask}-${idx}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-[11px]"
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-slate-200">{mo.mobileMask}</span>
                      <span className="text-teal-300">「{mo.content}」</span>
                      {mo.isUnsubscribe && <Badge variant="destructive">已拉黑 TD</Badge>}
                    </div>
                    <span className="font-mono text-slate-500">{mo.receiveTime || mo.loggedAt}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded border border-slate-800 bg-slate-950 px-3 py-2 text-[11px] text-slate-500">
                暂无上行 MO 记录；收到回调或点击「拉取上行」后将在此脱敏展示。
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* 智讯三网文本短信兜底通道真实接入配置面板 */}
      <Card className="mt-5 border-slate-800 bg-slate-900 text-slate-100">
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2 text-sm">
              智讯三网文本短信兜底通道（Mode 2 · HTTP API 真实接入）
              <Badge variant={zhixun?.configured ? (zhixun.enabled ? "success" : "warning") : "secondary"}>
                {zhixun?.configured ? (zhixun.enabled ? "已配置 · 已启用" : "已配置 · 未启用") : "待配置凭据"}
              </Badge>
            </CardTitle>
            <CardDescription className="mt-1 text-slate-400">
              对接 /sms/distinct/v1、/sms/batch/v1、/sms/balance/v1、/sms/report/v1 与 /sms/mo/v1（MD5 签名 + AES-128-GCM 加密存储）。
              {zhixun?.appkeyMasked ? ` 当前 appkey：${zhixun.appkeyMasked}（来源：${zhixun.source}）` : ""}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" onClick={probeZhixun} disabled={zxBusy !== null}>
              <Activity className="h-3.5 w-3.5" /> 查余额 / 测连通
            </Button>
            <Button size="sm" variant="secondary" onClick={pullZhixunReports} disabled={zxBusy !== null || !zhixun?.configured}>
              <RefreshCw className="h-3.5 w-3.5" /> 拉取状态报告
            </Button>
            <Button size="sm" variant="secondary" onClick={pullZhixunMo} disabled={zxBusy !== null || !zhixun?.configured}>
              <RefreshCw className="h-3.5 w-3.5" /> 拉取上行退订
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">接口地址（endpointUrl）</label>
              <Input
                className="border-slate-700 bg-slate-950 font-mono text-xs text-slate-100"
                value={zxEndpoint}
                onChange={(e) => setZxEndpoint(e.target.value)}
                placeholder="http://116.62.175.109:9090"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">appkey（留空保留原值）</label>
              <Input
                className="border-slate-700 bg-slate-950 font-mono text-xs text-slate-100"
                value={zxAppkey}
                onChange={(e) => setZxAppkey(e.target.value)}
                placeholder={zhixun?.appkeyMasked || "向智讯获取"}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">appcode（应用代码）</label>
              <Input
                className="border-slate-700 bg-slate-950 font-mono text-xs text-slate-100"
                value={zxAppcode}
                onChange={(e) => setZxAppcode(e.target.value)}
                placeholder="向智讯获取"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">appsecret（加密存储，永不回显）</label>
              <Input
                type="password"
                className="border-slate-700 bg-slate-950 font-mono text-xs text-slate-100"
                value={zxAppsecret}
                onChange={(e) => setZxAppsecret(e.target.value)}
                placeholder={zhixun?.configured ? "留空则保留已加密密钥" : "首次保存必填"}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">扩展号 extend（纯数字，选填）</label>
              <Input
                className="border-slate-700 bg-slate-950 font-mono text-xs text-slate-100"
                value={zxExtend}
                onChange={(e) => setZxExtend(e.target.value)}
                placeholder="例如：001"
              />
            </div>
            <div className="flex items-end justify-between gap-3">
              <label className="flex items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={zxEnabled}
                  onChange={(e) => setZxEnabled(e.target.checked)}
                />
                启用该通道
              </label>
              <Button size="sm" variant="teal" onClick={saveZhixunConfig} disabled={zxBusy !== null}>
                <Save className="h-3.5 w-3.5" /> 保存加密配置
              </Button>
            </div>
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-[11px] text-slate-400">
            <div>
              状态报告推送回调：<code className="text-teal-400">{zhixun?.callbackReportUrl ?? "https://xm5g.foreverkeo.com/api/callbacks/zhixun/report"}</code>
            </div>
            <div className="mt-1">
              上行退订推送回调：<code className="text-teal-400">{zhixun?.callbackMoUrl ?? "https://xm5g.foreverkeo.com/api/callbacks/zhixun/mo"}</code>
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-2 border-t border-slate-800 pt-3">
            <div className="w-44">
              <label className="mb-1 block text-[11px] text-slate-400">真机测试手机号</label>
              <Input
                className="border-slate-700 bg-slate-950 font-mono text-xs text-slate-100"
                value={zxTestMobile}
                onChange={(e) => setZxTestMobile(e.target.value)}
                placeholder="138xxxxxxxx"
              />
            </div>
            <div className="min-w-[240px] flex-1">
              <label className="mb-1 block text-[11px] text-slate-400">测试内容（须含智讯已报备【签名】）</label>
              <Input
                className="border-slate-700 bg-slate-950 text-xs text-slate-100"
                value={zxTestMsg}
                onChange={(e) => setZxTestMsg(e.target.value)}
              />
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={sendZhixunTestSms}
              disabled={zxBusy !== null || !zhixun?.configured}
            >
              <Send className="h-3.5 w-3.5" /> 发送测试短信
            </Button>
          </div>

          {zxMsg && (
            <div
              className={cn(
                "rounded-md border px-3 py-2 text-xs",
                zxMsg.tone === "ok"
                  ? "border-emerald-700/60 bg-emerald-950/60 text-emerald-300"
                  : "border-red-700/60 bg-red-950/60 text-red-300"
              )}
            >
              {zxMsg.text}
            </div>
          )}
        </CardContent>
      </Card>

      <div className="mt-5 grid gap-5 lg:grid-cols-12">
        <Card className="border-slate-800 bg-slate-900 text-slate-100 lg:col-span-5">
          <CardHeader>
            <CardTitle className="text-sm">L1–L4 终端能力画像分布（30 天一步直投）</CardTitle>
            <CardDescription className="text-slate-400">当前 MNP 携号转网路由条目：{mnp.length} 条</CardDescription>
          </CardHeader>
          <CardContent>
            <EChart option={profileOption} className="h-56 w-full" />
          </CardContent>
        </Card>

        <Card className="border-slate-800 bg-slate-900 text-slate-100 lg:col-span-7">
          <CardHeader>
            <CardTitle className="text-sm">连续 3 期空停号死号隔离池（自动拦截降本）</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {quarantine.map((q) => (
              <div key={q.mobileHash} className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs">
                <div>
                  <span className="font-mono font-semibold">{q.mobileMask}</span>
                  <span className="ml-3 text-slate-400">连续失败 {q.consecutiveFails} 期 · 错误码 {q.lastErrCode}</span>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant={q.status === "PAUSED" ? "destructive" : q.status === "RELEASED" ? "success" : "warning"}>
                    {q.status}
                  </Badge>
                  {q.status !== "RELEASED" && (
                    <Button size="sm" variant="teal" onClick={() => releaseNumber(q.mobileHash)}>
                      <Unlock className="h-3 w-3" /> 复核释放
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </WorkspaceShell>
  );
}

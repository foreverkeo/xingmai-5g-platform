import { describe, expect, it } from "vitest";
import {
  assertSmsWithin70Chars,
  calculateSmsLength,
  detectCarrierByPrefix,
  normalizeCarrierErrorCode,
  utf8ByteLength,
  validateCardButtonBytes,
  validateChatbotMenu,
} from "./index.js";

describe("UP 2.4 字节校验与固定菜单约束", () => {
  it("应正确计算 UTF-8 字节数（1 个汉字 = 3 Bytes）", () => {
    expect(utf8ByteLength("平安时报")).toBe(12);
    expect(utf8ByteLength("一键查看电子报期")).toBe(24);
    expect(utf8ByteLength("一键查看电子报全文")).toBe(27);
  });

  it("合规 3x4 菜单应通过校验", () => {
    const res = validateChatbotMenu({
      entries: [
        {
          displayText: "平安资讯",
          subEntries: [
            { displayText: "最新一期", action: { type: "reply", postbackData: "latest" } },
            { displayText: "反诈预警", action: { type: "reply", postbackData: "fraud" } },
            { displayText: "警务动态", action: { type: "reply", postbackData: "police" } },
            { displayText: "往期回顾", action: { type: "reply", postbackData: "archive" } },
          ],
        },
        {
          displayText: "政务服务",
          subEntries: [
            { displayText: "浙里办", action: { type: "urlAction", postbackData: "zlb", url: "https://gat.zj.gov.cn" } },
          ],
        },
        {
          displayText: "联系我们",
          action: { type: "dialerAction", postbackData: "call", phoneNumber: "110" },
        },
      ],
    });
    expect(res.valid).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.maxEntryBytes).toBe(12);
  });

  it("超 25 Bytes 与父级互斥、一级超 3、二级超 5 均应被拦截", () => {
    const res = validateChatbotMenu({
      entries: [
        {
          displayText: "超长一级菜单超过字节限制",
          action: { type: "reply", postbackData: "conflict" },
          subEntries: [
            { displayText: "1", action: { type: "reply", postbackData: "1" } },
            { displayText: "2", action: { type: "reply", postbackData: "2" } },
            { displayText: "3", action: { type: "reply", postbackData: "3" } },
            { displayText: "4", action: { type: "reply", postbackData: "4" } },
            { displayText: "5", action: { type: "reply", postbackData: "5" } },
            { displayText: "6", action: { type: "reply", postbackData: "6" } },
          ],
        },
        { displayText: "二", action: { type: "reply", postbackData: "2" } },
        { displayText: "三", action: { type: "reply", postbackData: "3" } },
        { displayText: "四", action: { type: "reply", postbackData: "4" } },
      ],
    });
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.includes("超过上限 25 Bytes"))).toBe(true);
    expect(res.errors.some((e) => e.includes("父级互斥"))).toBe(true);
    expect(res.errors.some((e) => e.includes("一级菜单数量"))).toBe(true);
    expect(res.errors.some((e) => e.includes("子菜单数量"))).toBe(true);
  });

  it("卡片按钮超过 25 Bytes 应被拦截", () => {
    const res = validateCardButtonBytes({
      cardType: "SINGLE_CARD",
      cards: [
        {
          title: "测试",
          description: "描述",
          mediaUrl: "https://gat.zj.gov.cn/a.png",
          mediaContentType: "image/png",
          height: "MEDIUM_HEIGHT",
          orientation: "VERTICAL",
          suggestions: [
            { type: "reply", displayText: "马上点击查看完整平安时报电子报", postbackData: "ok" },
          ],
        },
      ],
      globalSuggestions: [],
    });
    expect(res.valid).toBe(false);
    expect(res.maxButtonBytes).toBeGreaterThan(25);
  });
});

describe("传统短信 70 字硬拦截计算器", () => {
  it("恰好 70 字（含签名和短链）应通过", () => {
    const sig = "【浙江省公安厅新闻中心】"; // 12 chars
    const url = "https://pasb.gat.zj.gov.cn/1"; // 28 chars
    const body = "中".repeat(30); // 30 chars => total 70
    const res = assertSmsWithin70Chars({ signature: sig, content: body, shortUrl: url });
    expect(res.length).toBe(70);
    expect(res.remaining).toBe(0);
    expect(res.valid).toBe(true);
    expect(res.willSplit).toBe(false);
  });

  it("71 字应被硬拦截", () => {
    const sig = "【浙江省公安厅新闻中心】"; // 12
    const url = "https://pasb.gat.zj.gov.cn/1"; // 28
    const body = "中".repeat(31); // 31 => total 71
    const calc = calculateSmsLength({ signature: sig, content: body, shortUrl: url });
    expect(calc.length).toBe(71);
    expect(calc.valid).toBe(false);
    expect(calc.willSplit).toBe(true);
    expect(() => assertSmsWithin70Chars({ signature: sig, content: body, shortUrl: url })).toThrow(
      /超出单条 70 字硬限制/
    );
  });
});

describe("四网异构错误码归一化与号段识别", () => {
  it("应按规范映射五类归一化动作", () => {
    expect(normalizeCarrierErrorCode("CMCC", "DeliveredToTerminal")).toBe("DELIVRD");
    expect(normalizeCarrierErrorCode("CMCC", "DeliveredToNetwork")).toBe("DELIVRD");
    expect(normalizeCarrierErrorCode("CTCC", "DELIVRD")).toBe("DELIVRD");
    expect(normalizeCarrierErrorCode("CMCC", "SVC1002")).toBe("FB_TERM");
    expect(normalizeCarrierErrorCode("CUCC", "TERM_NO_RCS")).toBe("FB_TERM");
    expect(normalizeCarrierErrorCode("CMCC", "TIME_OUT")).toBe("FB_NET");
    expect(normalizeCarrierErrorCode("CMCC", "MB:0066")).toBe("EX_ABNORMAL");
    expect(normalizeCarrierErrorCode("CBN", "STOP")).toBe("EX_ABNORMAL");
    expect(normalizeCarrierErrorCode("CMCC", "SVC3001")).toBe("RT_RETRY");
    expect(normalizeCarrierErrorCode("CMCC", "GW_DISCONN")).toBe("RT_RETRY");
  });

  it("应准确识别广电 192 及三网号段", () => {
    expect(detectCarrierByPrefix("13800000001")).toBe("CMCC");
    expect(detectCarrierByPrefix("18900000002")).toBe("CTCC");
    expect(detectCarrierByPrefix("18600000003")).toBe("CUCC");
    expect(detectCarrierByPrefix("19200000004")).toBe("CBN");
    expect(detectCarrierByPrefix("12345")).toBeNull();
  });
});

import { z } from "zod";

export const UP24_MAX_BYTES = 25;
export const UP24_MAX_TOP_MENUS = 3;
export const UP24_MAX_SUB_MENUS = 5;

export function utf8ByteLength(input: string): number {
  return new TextEncoder().encode(input).length;
}

const ButtonTextSchema = z
  .string()
  .min(1, "按钮文字不能为空")
  .refine((val) => utf8ByteLength(val) <= UP24_MAX_BYTES, {
    message: `UTF-8 字节长度不能超过 ${UP24_MAX_BYTES} Bytes（约 8 个汉字）`,
  });

export const Up24SuggestionActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("reply"),
    displayText: ButtonTextSchema,
    postbackData: z.string().min(1).max(128),
  }),
  z.object({
    type: z.literal("urlAction"),
    displayText: ButtonTextSchema,
    url: z.string().url("跳转链接必须是合法 URL"),
    postbackData: z.string().min(1).max(128),
  }),
  z.object({
    type: z.literal("dialerAction"),
    displayText: ButtonTextSchema,
    phoneNumber: z.string().min(3).max(24),
    postbackData: z.string().min(1).max(128),
  }),
]);
export type Up24SuggestionAction = z.infer<typeof Up24SuggestionActionSchema>;

export const Up24CardSchema = z.object({
  title: z.string().min(1, "卡片标题不能为空").max(200),
  description: z.string().min(1, "卡片导读不能为空").max(2000),
  mediaUrl: z.string().min(1, "媒体链接不能为空"),
  mediaContentType: z.string().default("image/png"),
  thumbnailUrl: z.string().optional(),
  height: z.enum(["SHORT_HEIGHT", "MEDIUM_HEIGHT", "TALL_HEIGHT"]).default("MEDIUM_HEIGHT"),
  orientation: z.enum(["VERTICAL", "HORIZONTAL"]).default("VERTICAL"),
  suggestions: z.array(Up24SuggestionActionSchema).max(4).default([]),
});
export type Up24Card = z.infer<typeof Up24CardSchema>;

export const Up24CardPayloadSchema = z.object({
  cardType: z.enum(["SINGLE_CARD", "CAROUSEL"]).default("SINGLE_CARD"),
  cards: z.array(Up24CardSchema).min(1).max(10),
  globalSuggestions: z.array(Up24SuggestionActionSchema).max(4).default([]),
});
export type Up24CardPayload = z.infer<typeof Up24CardPayloadSchema>;

export const MenuActionSchema = z.object({
  type: z.enum(["reply", "urlAction", "dialerAction"]),
  postbackData: z.string().min(1).max(128),
  url: z.string().url().optional(),
  phoneNumber: z.string().optional(),
});

export const ChatbotSubMenuEntrySchema = z.object({
  displayText: ButtonTextSchema,
  action: MenuActionSchema,
});

export const ChatbotTopMenuEntrySchema = z.object({
  displayText: ButtonTextSchema,
  action: MenuActionSchema.optional(),
  subEntries: z.array(ChatbotSubMenuEntrySchema).max(UP24_MAX_SUB_MENUS).optional(),
});

export const ChatbotMenuSchema = z.object({
  entries: z.array(ChatbotTopMenuEntrySchema).min(1).max(UP24_MAX_TOP_MENUS),
});

export type ChatbotMenu = z.infer<typeof ChatbotMenuSchema>;

export interface MenuValidationResult {
  valid: boolean;
  errors: string[];
  maxEntryBytes: number;
}

/**
 * GSMA UP 2.4 固定菜单强校验：
 * 1. 一级菜单数量 <= 3
 * 2. 二级子菜单数量 <= 5
 * 3. 所有菜单 displayText 的 UTF-8 字节长度 <= 25 Bytes
 * 4. 父级互斥：如果一级菜单包含 subEntries，禁止同时绑定 action
 */
export function validateChatbotMenu(menu: unknown): MenuValidationResult {
  const errors: string[] = [];
  let maxEntryBytes = 0;

  if (!menu || typeof menu !== "object" || !Array.isArray((menu as { entries?: unknown }).entries)) {
    return { valid: false, errors: ["菜单结构无效：缺少 entries 数组"], maxEntryBytes: 0 };
  }

  const entries = (menu as { entries: Array<{ displayText?: string; action?: unknown; subEntries?: unknown[] }> }).entries;
  if (entries.length === 0 || entries.length > UP24_MAX_TOP_MENUS) {
    errors.push(`一级菜单数量必须在 1 到 ${UP24_MAX_TOP_MENUS} 之间，当前为 ${entries.length}`);
  }

  entries.forEach((entry, idx) => {
    const label = entry.displayText ?? "";
    const byteLen = utf8ByteLength(label);
    maxEntryBytes = Math.max(maxEntryBytes, byteLen);
    if (!label.trim()) {
      errors.push(`一级菜单 #${idx + 1} 名称不能为空`);
    } else if (byteLen > UP24_MAX_BYTES) {
      errors.push(`一级菜单「${label}」长度为 ${byteLen} Bytes，超过上限 ${UP24_MAX_BYTES} Bytes`);
    }

    const subEntries = Array.isArray(entry.subEntries) ? entry.subEntries : [];
    const hasSub = subEntries.length > 0;
    const hasAction = Boolean(entry.action);

    if (hasSub && hasAction) {
      errors.push(`一级菜单「${label}」违反父级互斥约束：含有子菜单时不可同时绑定动作`);
    }
    if (!hasSub && !hasAction) {
      errors.push(`一级菜单「${label}」既无子菜单也未绑定动作`);
    }
    if (subEntries.length > UP24_MAX_SUB_MENUS) {
      errors.push(`一级菜单「${label}」子菜单数量 ${subEntries.length} 超过上限 ${UP24_MAX_SUB_MENUS}`);
    }

    subEntries.forEach((rawSub, sIdx) => {
      const sub = rawSub as { displayText?: string; action?: unknown };
      const subLabel = sub.displayText ?? "";
      const subBytes = utf8ByteLength(subLabel);
      maxEntryBytes = Math.max(maxEntryBytes, subBytes);
      if (!subLabel.trim()) {
        errors.push(`一级菜单「${label}」下二级菜单 #${sIdx + 1} 名称不能为空`);
      } else if (subBytes > UP24_MAX_BYTES) {
        errors.push(`二级菜单「${subLabel}」长度为 ${subBytes} Bytes，超过上限 ${UP24_MAX_BYTES} Bytes`);
      }
      if (!sub.action) {
        errors.push(`二级菜单「${subLabel}」缺少动作定义`);
      }
    });
  });

  return {
    valid: errors.length === 0,
    errors,
    maxEntryBytes,
  };
}

export function validateCardButtonBytes(payload: Up24CardPayload): {
  valid: boolean;
  errors: string[];
  maxButtonBytes: number;
} {
  const errors: string[] = [];
  let maxButtonBytes = 0;

  const checkBtn = (text: string, scope: string) => {
    const bytes = utf8ByteLength(text);
    maxButtonBytes = Math.max(maxButtonBytes, bytes);
    if (bytes > UP24_MAX_BYTES) {
      errors.push(`${scope}按钮「${text}」长度为 ${bytes} Bytes，超过 ${UP24_MAX_BYTES} Bytes`);
    }
  };

  payload.cards.forEach((card, i) => {
    card.suggestions.forEach((s) => checkBtn(s.displayText, `卡片 #${i + 1} `));
  });
  payload.globalSuggestions.forEach((s) => checkBtn(s.displayText, "悬浮"));

  return {
    valid: errors.length === 0,
    errors,
    maxButtonBytes,
  };
}

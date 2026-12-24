import type { Page } from "playwright-core";

export interface DomHealingSuggestion {
  actionLabel: string;
  oldSelector: string;
  newSelector: string;
  confidence: number;
  reason: string;
  ariaSnapshot: string;
  generatedAt: string;
  status: "PENDING_OPS_APPROVAL" | "APPROVED" | "REJECTED";
}

/**
 * AI DOM 自愈候选选择器分析器：
 * 当确定性脚本选择器失效时，捕获精简 DOM / Accessibility 节点信息生成候选变更建议。
 * 严格红线：仅生成 diff 存入 healingDiffJson，必须经运维人员在界面点击“试跑验证并生效”后才能应用。
 */
export async function generateDomHealingSuggestion(
  page: Page,
  input: { actionLabel: string; oldSelector: string; expectedTextHint: string }
): Promise<DomHealingSuggestion> {
  const candidate = await page.evaluate((hint) => {
    const buttons = Array.from(document.querySelectorAll("button, a, input[type='submit'], [role='button']"));
    const matched = buttons.find((el) => (el.textContent ?? "").includes(hint) || el.getAttribute("data-action")?.includes(hint));
    if (!matched) {
      return { selector: "button[type='submit']", confidence: 0.42, aria: document.body.innerText.slice(0, 400) };
    }
    const id = matched.id ? `#${matched.id}` : "";
    const testId = matched.getAttribute("data-testid") ? `[data-testid="${matched.getAttribute("data-testid")}"]` : "";
    const text = (matched.textContent ?? "").trim().slice(0, 24);
    const selector = testId || id || `button:has-text("${text}")`;
    return {
      selector,
      confidence: testId ? 0.98 : id ? 0.94 : 0.86,
      aria: `${matched.tagName.toLowerCase()} text="${text}" id="${matched.id}" data-testid="${matched.getAttribute("data-testid") ?? ""}"`,
    };
  }, input.expectedTextHint);

  return {
    actionLabel: input.actionLabel,
    oldSelector: input.oldSelector,
    newSelector: candidate.selector,
    confidence: candidate.confidence,
    reason: `原选择器 ${input.oldSelector} 未命中元素；基于文本语义「${input.expectedTextHint}」与可访问性节点推断出候选选择器`,
    ariaSnapshot: candidate.aria,
    generatedAt: new Date().toISOString(),
    status: "PENDING_OPS_APPROVAL",
  };
}

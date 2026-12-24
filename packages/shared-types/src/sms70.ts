export const SMS_MAX_SINGLE_CHARS = 70;

export interface SmsLengthInput {
  signature?: string;
  content: string;
  shortUrl?: string;
}

export interface SmsLengthResult {
  fullText: string;
  length: number;
  remaining: number;
  maxChars: number;
  valid: boolean;
  willSplit: boolean;
}

export function composeFullSmsText({
  signature = "",
  content,
  shortUrl = "",
}: SmsLengthInput): string {
  const cleanSig = signature.trim();
  const cleanBody = content.trim();
  const cleanUrl = shortUrl.trim();

  let full = cleanBody;
  if (cleanSig && !full.startsWith(cleanSig)) {
    full = `${cleanSig}${full}`;
  }
  if (cleanUrl && !full.includes(cleanUrl)) {
    full = `${full}${cleanUrl}`;
  }
  return full;
}

/**
 * 传统兜底短信 70 字硬拦截计算器（包含【签名】与短链）
 * 按 Unicode 码点计数（与网关 UCS-2 计费口径一致）。
 */
export function calculateSmsLength(input: SmsLengthInput): SmsLengthResult {
  const fullText = composeFullSmsText(input);
  const length = Array.from(fullText).length;
  const remaining = SMS_MAX_SINGLE_CHARS - length;
  return {
    fullText,
    length,
    remaining,
    maxChars: SMS_MAX_SINGLE_CHARS,
    valid: length > 0 && length <= SMS_MAX_SINGLE_CHARS,
    willSplit: length > SMS_MAX_SINGLE_CHARS,
  };
}

export function assertSmsWithin70Chars(input: SmsLengthInput): SmsLengthResult {
  const res = calculateSmsLength(input);
  if (!res.fullText) {
    throw new Error("兜底短信内容不能为空");
  }
  if (!res.valid) {
    throw new Error(
      `兜底短信超长拦截：当前 ${res.length} 字（含签名与短链），超出单条 ${SMS_MAX_SINGLE_CHARS} 字硬限制 ${Math.abs(res.remaining)} 字`
    );
  }
  return res;
}

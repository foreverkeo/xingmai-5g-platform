import crypto from "node:crypto";

const DEFAULT_AES_KEY_HEX = "0123456789abcdef0123456789abcdef"; // 16 bytes (128-bit) dev default
const DEFAULT_HMAC_PEPPER = "xingmai-2027-hmac-pepper-change-in-production";

function resolveAesKey(keyHex?: string): Buffer {
  const hex = (keyHex ?? process.env.AES_KEY_HEX ?? DEFAULT_AES_KEY_HEX).trim();
  const key = Buffer.from(hex, "hex");
  if (key.length !== 16) {
    throw new Error(`AES_KEY_HEX 必须为 16 字节（32 位十六进制字符），当前 ${key.length} 字节`);
  }
  return key;
}

function resolvePepper(pepper?: string): string {
  return pepper ?? process.env.HMAC_PEPPER ?? DEFAULT_HMAC_PEPPER;
}

/**
 * AES-128-GCM 随机 IV 加密
 * 存储格式严格遵循规范：iv_hex:authTag_hex:cipher_hex
 */
export function encryptAes128Gcm(plainText: string, keyHex?: string): string {
  const key = resolveAesKey(keyHex);
  const iv = crypto.randomBytes(12); // GCM 推荐 96-bit nonce
  const cipher = crypto.createCipheriv("aes-128-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
}

export function decryptAes128Gcm(payload: string, keyHex?: string): string {
  const parts = payload.split(":");
  if (parts.length !== 3) {
    throw new Error("密文格式非法：期望 iv_hex:authTag_hex:cipher_hex");
  }
  const [ivHex, authTagHex, cipherHex] = parts;
  const key = resolveAesKey(keyHex);
  const iv = Buffer.from(ivHex, "hex");
  const authTag = Buffer.from(authTagHex, "hex");
  const encrypted = Buffer.from(cipherHex, "hex");
  const decipher = crypto.createDecipheriv("aes-128-gcm", key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString("utf8");
}

/**
 * HMAC-SHA256 盲索引（用于精确查询、去重、黑名单与 MNP 匹配，绝不明文落库）
 */
export function blindIndexMobile(mobile: string, pepper?: string): string {
  return crypto
    .createHmac("sha256", resolvePepper(pepper))
    .update(mobile.trim())
    .digest("hex");
}

/**
 * 手机号默认脱敏展示：138****0001
 */
export function maskMobile(mobile: string): string {
  const clean = mobile.trim();
  if (clean.length < 7) {
    return "****";
  }
  return `${clean.slice(0, 3)}****${clean.slice(-4)}`;
}

export function protectMobile(mobile: string, keyHex?: string, pepper?: string): {
  mobileEnc: string;
  mobileHash: string;
  mobileMask: string;
} {
  const clean = mobile.trim();
  return {
    mobileEnc: encryptAes128Gcm(clean, keyHex),
    mobileHash: blindIndexMobile(clean, pepper),
    mobileMask: maskMobile(clean),
  };
}

export function sha256Hex(content: string | Buffer): string {
  return crypto.createHash("sha256").update(content).digest("hex");
}

export function computeIssueDedupHash(input: {
  chatbotId: string;
  title: string;
  summary: string;
  targetUrl: string;
  recipientGroupId: string;
}): string {
  return sha256Hex(
    [
      input.chatbotId,
      input.title.trim(),
      input.summary.trim(),
      input.targetUrl.trim(),
      input.recipientGroupId,
    ].join("|")
  );
}

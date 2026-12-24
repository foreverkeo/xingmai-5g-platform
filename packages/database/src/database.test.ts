import { describe, expect, it } from "vitest";
import {
  blindIndexMobile,
  computeIssueDedupHash,
  decryptAes128Gcm,
  encryptAes128Gcm,
  maskMobile,
  prisma,
  protectMobile,
} from "./index.js";

describe("AES-128-GCM 加密与 HMAC-SHA256 盲索引", () => {
  it("应输出 iv_hex:authTag_hex:cipher_hex 并能正确解密", () => {
    const mobile = "13857101234";
    const enc = encryptAes128Gcm(mobile);
    const parts = enc.split(":");
    expect(parts.length).toBe(3);
    expect(parts[0].length).toBe(24); // 12 bytes random IV
    expect(parts[1].length).toBe(32); // 16 bytes GCM auth tag
    expect(decryptAes128Gcm(enc)).toBe(mobile);

    // 随机 IV 保证同明文密文不同
    const enc2 = encryptAes128Gcm(mobile);
    expect(enc2).not.toBe(enc);
    expect(decryptAes128Gcm(enc2)).toBe(mobile);
  });

  it("密文被篡改时 GCM 校验必须抛错", () => {
    const enc = encryptAes128Gcm("19257100001");
    const [iv, tag, cipher] = enc.split(":");
    const tampered = `${iv}:${tag}:${cipher.slice(0, -2)}ff`;
    expect(() => decryptAes128Gcm(tampered)).toThrow();
  });

  it("盲索引稳定一致且脱敏格式正确", () => {
    const p = protectMobile("18857108899");
    expect(p.mobileMask).toBe("188****8899");
    expect(p.mobileHash).toBe(blindIndexMobile("18857108899"));
    expect(p.mobileHash.length).toBe(64);
    expect(maskMobile("19200001234")).toBe("192****1234");
  });

  it("防重哈希对相同业务要素保持一致", () => {
    const h1 = computeIssueDedupHash({
      chatbotId: "bot1",
      title: "平安时报 001",
      summary: "导读",
      targetUrl: "https://pasb.gat.zj.gov.cn/1",
      recipientGroupId: "grp1",
    });
    const h2 = computeIssueDedupHash({
      chatbotId: "bot1",
      title: "平安时报 001",
      summary: "导读",
      targetUrl: "https://pasb.gat.zj.gov.cn/1",
      recipientGroupId: "grp1",
    });
    expect(h1).toBe(h2);
  });
});

describe("SysAuditLog 只追加防篡改触发器与种子验证", () => {
  it("应阻止对 SysAuditLog 执行 UPDATE 与 DELETE", async () => {
    const log = await prisma.sysAuditLog.create({
      data: {
        tenantId: "tenant_zj_gat_2027",
        module: "TEST",
        action: "IMMUTABILITY_CHECK",
        clientIp: "127.0.0.1",
        result: "SUCCESS",
      },
    });

    await expect(
      prisma.sysAuditLog.update({
        where: { id: log.id },
        data: { result: "TAMPERED" },
      })
    ).rejects.toThrow(/append-only/i);

    await expect(
      prisma.sysAuditLog.delete({
        where: { id: log.id },
      })
    ).rejects.toThrow(/append-only/i);
  });

  it("种子数据应完整初始化 6 类用户与 1000 条模拟号码", async () => {
    const userCount = await prisma.sysUser.count();
    const memberCount = await prisma.recipientMember.count({
      where: { groupId: "grp_prod_all_2027" },
    });
    const cbnCount = await prisma.recipientMember.count({
      where: { groupId: "grp_prod_all_2027", carrier: "CBN" },
    });
    expect(userCount).toBeGreaterThanOrEqual(6);
    expect(memberCount).toBe(1000);
    expect(cbnCount).toBe(80);
  });
});

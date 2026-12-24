import { prisma } from "./index.js";

/**
 * 数据库级防篡改保护：强制收回对 SysAuditLog 的 UPDATE 与 DELETE 能力
 * （即使在 superuser 连接下也由触发器硬拦截，确保满足 180 天+防篡改合规要求）
 */
export async function installAuditLogImmutabilityGuard(): Promise<void> {
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION prevent_sys_audit_log_modify()
    RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'SysAuditLog is append-only: % operation is forbidden', TG_OP;
    END;
    $$ LANGUAGE plpgsql;
  `);

  await prisma.$executeRawUnsafe(`
    DROP TRIGGER IF EXISTS trg_sys_audit_log_immutable ON "SysAuditLog";
  `);

  await prisma.$executeRawUnsafe(`
    CREATE TRIGGER trg_sys_audit_log_immutable
    BEFORE UPDATE OR DELETE ON "SysAuditLog"
    FOR EACH ROW
    EXECUTE FUNCTION prevent_sys_audit_log_modify();
  `);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  installAuditLogImmutabilityGuard()
    .then(() => {
      console.log("[audit-guard] SysAuditLog append-only trigger installed.");
      return prisma.$disconnect();
    })
    .catch(async (err) => {
      console.error("[audit-guard] failed:", err);
      await prisma.$disconnect();
      process.exit(1);
    });
}

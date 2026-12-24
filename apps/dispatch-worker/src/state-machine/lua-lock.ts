import type { Redis } from "ioredis";

/**
 * Redis Lua 终态互斥锁（防重计费核心）
 * Key: lock:msg:final:{parentMsgId} (TTL 72h = 259200s)
 * 返回 1：本次成功抢占终态锁，允许置 billCount = 1 并取消后续回落定时器
 * 返回 0：已有 DELIVRD 终态，丢弃重复回执，严禁双计费
 */
const TERMINAL_LOCK_LUA = `
local current = redis.call('GET', KEYS[1])
if current == 'DELIVRD' then
  return 0
end
redis.call('SET', KEYS[1], ARGV[1], 'EX', tonumber(ARGV[2]))
return 1
`;

export const TERMINAL_LOCK_TTL_SECONDS = 72 * 3600; // 72h

export async function acquireFinalDelivrdLock(
  redis: Redis,
  parentMsgId: string,
  ttlSeconds = TERMINAL_LOCK_TTL_SECONDS
): Promise<boolean> {
  const key = `lock:msg:final:${parentMsgId}`;
  const res = await redis.eval(TERMINAL_LOCK_LUA, 1, key, "DELIVRD", String(ttlSeconds));
  return Number(res) === 1;
}

export async function batchAcquireFinalDelivrdLocks(
  redis: Redis,
  parentMsgIds: string[],
  ttlSeconds = TERMINAL_LOCK_TTL_SECONDS
): Promise<boolean[]> {
  if (parentMsgIds.length === 0) return [];
  const pipe = redis.pipeline();
  for (const id of parentMsgIds) {
    pipe.eval(TERMINAL_LOCK_LUA, 1, `lock:msg:final:${id}`, "DELIVRD", String(ttlSeconds));
  }
  const results = await pipe.exec();
  return (results ?? []).map(([err, val]) => !err && Number(val) === 1);
}

export async function getTerminalLockState(redis: Redis, parentMsgId: string): Promise<string | null> {
  return redis.get(`lock:msg:final:${parentMsgId}`);
}

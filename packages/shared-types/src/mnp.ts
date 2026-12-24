import type { CarrierCode } from "./enums.js";

const MOBILE_REGEX = /^1[3-9]\d{9}$/;

const CMCC_PREFIXES = new Set([
  "134", "135", "136", "137", "138", "139",
  "147", "148", "150", "151", "152", "157",
  "158", "159", "172", "178", "182", "183",
  "184", "187", "188", "195", "197", "198",
]);

const CTCC_PREFIXES = new Set([
  "133", "149", "153", "173", "174", "177",
  "180", "181", "189", "190", "191", "193", "199",
]);

const CUCC_PREFIXES = new Set([
  "130", "131", "132", "145", "146", "155",
  "156", "166", "167", "171", "175", "176",
  "185", "186", "196",
]);

const CBN_PREFIXES = new Set(["192"]);

export function isValidChineseMobile(mobile: string): boolean {
  return MOBILE_REGEX.test(mobile.trim());
}

/**
 * 依据中国大陆号段识别基础归属运营商（含中国广电 192 号段）
 */
export function detectCarrierByPrefix(mobile: string): CarrierCode | null {
  const normalized = mobile.trim();
  if (!isValidChineseMobile(normalized)) return null;
  const prefix = normalized.slice(0, 3);
  if (CBN_PREFIXES.has(prefix)) return "CBN";
  if (CMCC_PREFIXES.has(prefix)) return "CMCC";
  if (CTCC_PREFIXES.has(prefix)) return "CTCC";
  if (CUCC_PREFIXES.has(prefix)) return "CUCC";
  return "CMCC";
}

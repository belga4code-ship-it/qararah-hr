import "server-only";
import { createHash } from "node:crypto";
import { qararahReportUser } from "@/lib/qararah-report-access";

const TTL = 15 * 60 * 1000;
const MAX_BYTES = 1_500_000;

export function reportCacheKey(kind: string, values: Record<string, string>) {
  return kind + ":" + createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

export async function cachedQararahReport<T extends object>(
  key: string, force: boolean, load: () => Promise<T>,
): Promise<T & { _cache: { savedAt: string; stale: boolean; stored: boolean; source: "live" | "cache" } }> {
  const access = await qararahReportUser();
  if (!access) throw new Error("غير مصرح.");
  const db = access.supabase;
  const { data: record } = await db.from("qararah365_report_cache").select("payload,saved_at")
    .eq("cache_key", key).maybeSingle();
  const old = record && Date.now() - Date.parse(record.saved_at) < 7 * 86400000 ? record : null;
  const age = old ? Date.now() - Date.parse(old.saved_at) : Infinity;
  if (old && !force && age >= 0 && age < TTL)
    return { ...(old.payload as T), _cache: { savedAt: old.saved_at, stale: false, stored: true, source: "cache" } };
  try {
    const payload = await load();
    const savedAt = new Date().toISOString();
    const stored = Buffer.byteLength(JSON.stringify(payload), "utf8") <= MAX_BYTES;
    if (stored) {
      const { error } = await db.from("qararah365_report_cache").upsert({
        cache_key: key, payload, saved_at: savedAt, created_by: access.user.id,
      }, { onConflict: "cache_key" });
      if (!error) {
        // Retain recent successful snapshots and bound old cache growth.
        await db.rpc("prune_qararah365_report_cache");
        return { ...payload, _cache: { savedAt, stale: false, stored: true, source: "live" } };
      }
    }
    return { ...payload, _cache: { savedAt, stale: false, stored: false, source: "live" } };
  } catch (error) {
    if (old) return { ...(old.payload as T), _cache: { savedAt: old.saved_at, stale: true, stored: true, source: "cache" } };
    throw error;
  }
}

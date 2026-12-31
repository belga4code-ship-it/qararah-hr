import "server-only";
import { createHash } from "node:crypto";
import { qararahReportReader, qararahStockReader } from "@/lib/qararah-report-access";
import type { DriveFallback } from "./qararah-drive-fallback";

const TTL = 15 * 60 * 1000;
const MAX_BYTES = 1_500_000;

export function reportCacheKey(kind: string, values: Record<string, string>) {
  return kind + ":" + createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

export function reportFailureMessage(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : "";
  return /نسخ? Drive|Google Drive|الفترة المطلوبة تتجاوز شهراً/.test(message) ? message : fallback;
}

export async function cachedQararahReport<T extends object>(
  key: string, force: boolean, load: () => Promise<T>, drive?: () => Promise<DriveFallback<T>>,
  preferDrive = false,
): Promise<T & { _cache: { savedAt: string; stale: boolean; stored: boolean; source: "live" | "cache" | "drive";
  coverage?: { from: string; to: string }; driveFileId?: string; note?: string } }> {
  // Keys are built server-side. Stock-only users keep their normal cache RLS.
  const access = key.startsWith("stock:") ? await qararahStockReader() : await qararahReportReader();
  if (!access) throw new Error("غير مصرح.");
  const db = access.supabase;
  const { data: record } = await db.from("qararah365_report_cache").select("payload,saved_at")
    .eq("cache_key", key).maybeSingle();
  const old = record && Date.now() - Date.parse(record.saved_at) < 7 * 86400000 ? record : null;
  const age = old ? Date.now() - Date.parse(old.saved_at) : Infinity;
  if (old && !force && !preferDrive && age >= 0 && age < TTL)
    return { ...(old.payload as T), _cache: { savedAt: old.saved_at, stale: false, stored: true, source: "cache" } };
  const loadDrive = async () => {
    if (!drive) throw new Error("لا تتوفر نسخة Google Drive لهذا التقرير.");
    const found = await drive();
    const ledger = found.snapshot.dataset === "customer_ledger" || found.snapshot.dataset === "supplier_ledger";
    return { ...found.payload, _cache: { savedAt: found.snapshot.fetchedAt, stale: true, stored: true,
      source: "drive" as const, coverage: { from: ledger ? `${found.snapshot.to.slice(0, 4)}-01-01` : found.snapshot.from,
        to: found.snapshot.to }, driveFileId: found.fileId,
      note: "نسخة Google Drive متحقق من سلامتها. بعض الحقول الإضافية قد لا تكون محفوظة." } };
  };
  if (preferDrive) {
    try { return await loadDrive(); }
    catch (error) {
      if (old) return { ...(old.payload as T), _cache: { savedAt: old.saved_at, stale: true, stored: true, source: "cache" } };
      throw error;
    }
  }
  try {
    const payload = await load();
    const savedAt = new Date().toISOString();
    const stored = Buffer.byteLength(JSON.stringify(payload), "utf8") <= MAX_BYTES;
    if (access.canManage && stored) {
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
    if (drive) {
      try { return await loadDrive(); }
      catch (driveError) {
        if (!old) throw driveError;
      }
    }
    if (old) return { ...(old.payload as T), _cache: { savedAt: old.saved_at, stale: true, stored: true, source: "cache" } };
    throw error;
  }
}

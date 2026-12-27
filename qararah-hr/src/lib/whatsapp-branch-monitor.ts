import "server-only";
import { createAdminClient } from "./supabase/admin";
import { checkBranches, healthAdmin, healthScope, type HealthResult } from "./whatsapp-branch-health";
import { normalizePhone } from "./whatsapp-report-policy";
import { qrStatus, sendQrReport } from "./whatsapp-qr-runtime";

type Db = ReturnType<typeof createAdminClient>;
type Previous = { slot: number; ok: boolean | null; last_success: number | null; incident: number | null };
const checks = "whatsapp_branch_checks",
  notices = "whatsapp_branch_notices";
const interval = 900000;
const slotNow = () => Math.floor(Date.now() / interval);
function enabled() {
  return (
    process.env.WHATSAPP_BRANCH_MONITOR === "true" &&
    process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED === "true" &&
    process.env.WHATSAPP_QR_ALLOWED === "true" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  );
}
export function transition(previous: Previous | null, slot: number, ok: boolean | null) {
  if (previous && previous.slot >= slot) return null;
  const active = previous?.incident ?? null;
  const consecutive = ok === false && previous?.ok === false && previous.slot === slot - 1;
  const incident = ok === true ? null : (active ?? (consecutive ? slot - 1 : null));
  const last_success = ok === true ? slot : (previous?.last_success ?? null);
  const event: "up" | "down" | null =
    ok === true && active !== null ? "up" : ok === false && incident !== null ? "down" : null;
  return { state: { slot, ok, last_success, incident }, event, started: active ?? incident };
}

async function targets(db: Db) {
  const phones = [
    process.env.WHATSAPP_HEALTH_ADMIN_PHONE,
    process.env.WHATSAPP_HEALTH_OWNER_PHONE,
    ...(process.env.WHATSAPP_HEALTH_MANAGER_PHONES || "").split(","),
  ]
    .map((v) => normalizePhone(v || ""))
    .filter(Boolean);
  if (!phones.length) return [];
  const [settings, users, commands] = await Promise.all([
    db.from("whatsapp_report_settings").select("enabled,provider").eq("id", true).single(),
    db
      .from("whatsapp_report_users")
      .select("id,phone,enabled,branch_id,allowed_commands,owner_mode")
      .eq("enabled", true)
      .in("phone", phones),
    db.from("whatsapp_report_commands").select("phrase,branch_id,report_key,enabled").eq("enabled", true),
  ]);
  if (settings.error || users.error || commands.error) throw Error("Monitoring access unavailable");
  if (!settings.data?.enabled || settings.data.provider !== "qr") return [];
  return users.data.flatMap((user) => {
    if (!Array.isArray(user.allowed_commands) || !phones.includes(user.phone)) return [];
    const admin = healthAdmin(user, user.phone);
    const scope = healthScope(user, commands.data);
    const owner =
      user.owner_mode === true &&
      user.branch_id === "holding" &&
      user.phone === normalizePhone(process.env.WHATSAPP_HEALTH_OWNER_PHONE || "");
    if (!admin && !owner) {
      if (
        !(process.env.WHATSAPP_HEALTH_MANAGER_PHONES || "")
          .split(",")
          .map(normalizePhone)
          .includes(user.phone)
      )
        return [];
      if (user.branch_id === "holding" || !scope.get(user.branch_id)?.has("branch_manager")) return [];
      scope.forEach((_, id) => {
        if (id !== user.branch_id) scope.delete(id);
      });
    }
    return [{ id: user.id, phone: user.phone, admin, scope }];
  });
}
type Target = Awaited<ReturnType<typeof targets>>[number];
async function notify(
  db: Db,
  target: Target,
  row: HealthResult,
  event: "up" | "down",
  incident: number,
  slot: number,
  last: number | null,
) {
  if (qrStatus().status !== "connected") return;
  const match = { branch_id: row.id, recipient: target.id, incident };
  if (event === "up") {
    const down = await db
      .from(notices)
      .select("status")
      .match({ ...match, event: "down" })
      .maybeSingle();
    if (down.error || down.data?.status !== "sent") return;
  }
  const key = { ...match, event };
  const claim = await db
    .from(notices)
    .upsert(key, { onConflict: "branch_id,incident,recipient,event", ignoreDuplicates: true })
    .select("status")
    .maybeSingle();
  if (claim.error) throw Error("Alert claim failed");
  if (!claim.data) return;
  let status = "cancelled";
  try {
    const current = (await targets(db)).find(
      (t) => t.id === target.id && t.phone === target.phone && t.scope.has(row.id),
    );
    if (!current || !enabled() || slotNow() !== slot || qrStatus().status !== "connected") return;
    const duration = (slot - incident) * 15;
    const when =
      last === null
        ? "غير متاح"
        : new Date(last * interval).toLocaleString("en-GB", { timeZone: "Africa/Tripoli" });
    const message =
      event === "up"
        ? "✅ رجع اتصال " + row.name
        : "🚨 تعذر الوصول لشركة " +
          row.name +
          (current.admin ? "\n" + row.issue : "") +
          "\nآخر فحص ناجح بتوقيت طرابلس · " +
          when;
    status = "failed";
    await sendQrReport(current.phone, message + "\nمن أول فحص فشل · حوالي " + duration + " دقيقة");
    status = "sent";
  } finally {
    const result = await db.from(notices).update({ status }).match(key);
    if (result.error) console.error("Branch notification status unavailable");
  }
}
export async function monitorBranches(db: Db, slot: number) {
  if (!enabled()) return;
  const recipients = await targets(db);
  const scope = new Map<string, Set<string>>();
  for (const target of recipients) for (const [id, keys] of target.scope) scope.set(id, keys);
  if (!scope.size) return;
  const rows = await checkBranches(scope, "quick", "");
  for (const row of rows) {
    if (!enabled() || slotNow() !== slot) return;
    const prior = await db
      .from(checks)
      .select("slot,ok,last_success,incident")
      .eq("branch_id", row.id)
      .order("slot", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (prior.error) throw Error("Check history unavailable");
    const next = transition(prior.data, slot, row.ok);
    if (!next) continue;
    const saved = await db
      .from(checks)
      .upsert(
        { ...next.state, branch_id: row.id, issue: row.issue, latency_ms: row.ms },
        { onConflict: "branch_id,slot", ignoreDuplicates: true },
      )
      .select("slot")
      .maybeSingle();
    if (saved.error) throw Error("Check history write failed");
    if (!saved.data || !next.event || next.started === null) continue;
    for (const t of recipients)
      if (t.scope.has(row.id)) {
        try {
          await notify(db, t, row, next.event, next.started, slot, prior.data?.last_success ?? null);
        } catch {
          console.error("Branch notification failed");
        }
      }
  }
}
const state = globalThis as typeof globalThis & { branchMonitor?: ReturnType<typeof setInterval> };
export function startBranchMonitor() {
  if (!enabled() || state.branchMonitor) return;
  let busy = false,
    last = -1;
  async function tick() {
    const slot = slotNow();
    // Sample near the quarter hour even across restarts. Never dispatch a burst of missed slots.
    if (
      !enabled() ||
      busy ||
      slot === last ||
      Date.now() % interval >= 120000 ||
      qrStatus().status !== "connected"
    )
      return;
    busy = true;
    try {
      await monitorBranches(createAdminClient(), slot);
      last = slot;
    } catch {
      console.error("Branch monitoring unavailable");
    } finally {
      busy = false;
    }
  }
  state.branchMonitor = setInterval(tick, 60000);
  state.branchMonitor.unref();
  void tick();
}

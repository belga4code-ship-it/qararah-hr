import "server-only";
import { serializeReport } from "./whatsapp-report-queue";
import { createAdminClient } from "@/lib/supabase/admin";
import { readActualDebt } from "./whatsapp-actual-debt";
import {
  combined,
  localPlan,
  managerReport,
  plan,
  snapshot,
  type Slot,
  type Snapshot,
} from "./whatsapp-manager-plan";
import { qrStatus, sendManagerPreview } from "./whatsapp-qr-runtime";

type Db = ReturnType<typeof createAdminClient>;
const table = "whatsapp_manager_debt_runs";
const restrictedLaunch = (globalThis as typeof globalThis & { debtRelease?: {active:boolean} }).debtRelease ??= { active:false };
const enabled = () =>
  process.env.WHATSAPP_MANAGER_DEBT === "true" &&
  process.env.WHATSAPP_QR_ALLOWED === "true" &&
  (process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED === "true" || restrictedLaunch.active) &&
  process.env.NEXT_PHASE !== "phase-production-build";
export async function destination(db: Db, slot: Slot) {
  if (!enabled() || qrStatus().status !== "connected") return null;
  const settings = await db.from("whatsapp_report_settings").select("provider,enabled").eq("id", true).single();
  if (settings.error || !settings.data?.enabled || settings.data.provider !== "qr") return null;
  const grant = await db
    .from("whatsapp_debt_managers")
    .select("phone,name")
    .eq("scope", slot[2])
    .eq("enabled", true)
    .maybeSingle();
  if (grant.error || !grant.data || !/^\+2189\d{8}$/.test(grant.data.phone)) return null;
  // Explicit schedule-only grants do not create users or grant interactive commands.
  const account = await db
    .from("whatsapp_report_users")
    .select("enabled,branch_id")
    .eq("phone", grant.data.phone)
    .maybeSingle();
  if (
    account.error ||
    (account.data && (!account.data.enabled || ![slot[2], "holding"].includes(account.data.branch_id)))
  )
    return null;
  return grant.data as { phone: string; name: string };
}
export async function prepareManagerReport(slot: Slot, day: string, name: string, parts: () => Promise<Snapshot[]>) {
  const data = slot[0] === "combined" ? combined(day, await parts()) :
    snapshot(slot, day, (await readActualDebt(slot[0], day, true)).data);
  const { caption, preview } = managerReport(slot, data, name);
  const image = preview.rows.length
    ? await (await import("./whatsapp-top-debt-image")).debtImage(preview)
    : undefined;
  return { data, caption, image };
}
async function officialParts(db: Db, day: string) {
  const result = await db.from(table).select("snapshot").eq("day", day).neq("unit", "combined");
  if (result.error) throw Error("Missing snapshots");
  return (result.data ?? []).map((r) => r.snapshot as Snapshot);
}
export async function managerTick(now = new Date()) {
  const { day, due } = localPlan(now);
  if (!due.length || !enabled() || qrStatus().status !== "connected") return;
  const db = createAdminClient();
  const claim = await db.rpc("claim_manager_debt", { p_day: day, p_units: due });
  if (claim.error) throw Error("Schedule unavailable");
  const job = claim.data?.[0];
  const slot = plan.find((s) => s[0] === job?.unit_id);
  if (!slot || !due.includes(slot[0])) return;
  const update = (values: Record<string, unknown>, state: string) =>
    db.from(table).update(values).eq("token", job.lease).eq("state", state).select("token").maybeSingle();
  let started = false;
  try {
    const target = await destination(db, slot);
    if (!target) throw Error("Missing destination");
    const { data, caption, image } = await prepareManagerReport(slot, day, target.name, () => officialParts(db, day));
    const current = localPlan(new Date());
    if (
      current.day !== day ||
      !current.due.includes(slot[0]) ||
      (await destination(db, slot))?.phone !== target.phone
    )
      throw Error("Scope changed");
    const ready = await update({ state: "sending", snapshot: data, recipient: target.phone }, "preparing");
    if (ready.error || !ready.data) throw Error("Lost claim");
    started = true;
    await sendManagerPreview(target.phone, caption, image, async () => {
      const ack = await db.from(table).update({ delivered_at: new Date().toISOString() })
        .eq("token", job.lease).eq("recipient", target.phone).in("state", ["sending", "sent", "unknown"]);
      if (ack.error) throw Error("Receipt unavailable");
    });
    const sent = await update({ state: "sent", sent_at: new Date().toISOString() }, "sending");
    if (sent.error || !sent.data) throw Error("Confirmation unavailable");
  } catch {
    await update({ state: started ? "unknown" : "retry" }, started ? "sending" : "preparing");
    console.error("Manager debt", slot[0], started ? "delivery unconfirmed" : "preparation failed");
  }
}

export async function scheduledPdf(db: Db, phone: string, phrase: string) {
  const match = /^pdf(?: ([1-9]))?$/i.exec(phrase);
  if (!match || !enabled()) return;
  const { day } = localPlan(new Date());
  const specific = match[1] ? plan[Number(match[1]) - 1] : undefined;
  if (!specific) {
    const active = await db
      .from("whatsapp_center_sessions")
      .select("state")
      .eq("phone", phone)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();
    if (active.error || (active.data && !["home", "section"].includes(active.data.state?.step))) return;
  }
  let q = db.from(table).select("unit,snapshot").eq("day", day).eq("recipient", phone).eq("state", "sent");
  if (specific) q = q.eq("unit", specific[0]);
  const result = await q.order("sent_at", { ascending: false }).limit(1).maybeSingle();
  const s: Snapshot = result.data?.snapshot;
  const slot = plan.find((v) => v[0] === result.data?.unit);
  if (
    result.error ||
    !slot ||
    !s?.rows.length ||
    s.day !== day ||
    s.unit !== slot[0] ||
    (specific && slot !== specific)
  )
    return;
  const grant = await destination(db, slot);
  if (grant?.phone !== phone) return;
  return {
    report: managerReport(slot, s, grant.name).pdf,
    allowed: async () => localPlan(new Date()).day === day && (await destination(db, slot))?.phone === phone,
  };
}
// A release is approved by the database only after all receipts, resource checks
// and an exact WhatsApp directory match. No chat or message is sent by lookup.
export function startRestrictedLaunch() {
  const sha = process.env.RENDER_GIT_COMMIT;
  if (!sha || process.env.WHATSAPP_MANAGER_DEBT !== undefined ||
      process.env.RENDER_EXTERNAL_HOSTNAME !== "qararah-hr.onrender.com" ||
      process.env.WHATSAPP_QR_ALLOWED !== "true" || !process.env.RENDER_WEB_CONCURRENCY) return;
  async function verify() {
    try {
      if (qrStatus().status !== "connected") return;
      const db = createAdminClient();
      const check = await db.rpc("manager_release_check", { revision:sha, matches:null });
      if (check.error) throw Error();
      let ready = check.data === "ready";
      if (check.data === "lookup") {
        const grants = await db.from("whatsapp_debt_managers").select("scope,phone").order("scope");
        if (grants.error || grants.data?.length !== 6) throw Error();
        const { registeredManagers } = await import("./whatsapp-qr-runtime");
        const found = await registeredManagers(grants.data.map(g => g.phone));
        const matches = grants.data.filter((_,i) => found[i]).map(g => g.scope);
        const result = await db.rpc("manager_release_check", { revision:sha, matches });
        ready = !result.error && result.data === "ready";
      }
      if (!ready || process.env.WHATSAPP_MANAGER_DEBT !== undefined) return;
      restrictedLaunch.active = true;
      process.env.WHATSAPP_MANAGER_DEBT = "true";
      startManagerSchedule();
      console.info("Restricted manager schedule ready");
    } catch { console.error("Manager readiness unavailable"); }
    finally {
      if (!restrictedLaunch.active) setTimeout(verify, 60000).unref();
    }
  }
  setTimeout(verify, 20000).unref();
}

export function startManagerSchedule() {
  const holder = globalThis as typeof globalThis & { managerDebtRunning?: boolean };
  if (!enabled() || holder.managerDebtRunning) return;
  holder.managerDebtRunning = true;
  if (process.env.WHATSAPP_INVOICE_REMINDERS === "true") {
    void import("./whatsapp-invoice-schedule").then(m => m.startInvoiceSchedule())
      .catch(() => console.error("Invoice reminders unavailable"));
  }
  async function tick() {
    try {
      if (localPlan(new Date()).due.length) await serializeReport(() => managerTick());
    } catch {
      console.error("Manager debt schedule unavailable");
    } finally {
      setTimeout(tick, 30000).unref();
    }
  }
  void tick();
}

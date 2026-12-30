/**
 * Deployment on a persistent Node QR worker: apply the whatsapp_owner_schedule
 * migration first, configure the enabled QR provider and eligible owner, then
 * restart with WHATSAPP_QR_ALLOWED=true, WHATSAPP_ERP_READ_ONLY_CONFIRMED=true
 * and WHATSAPP_OWNER_SCHEDULE=true. Additionally set WHATSAPP_OWNER_ALERTS=true
 * for exceptional alerts. Omit the schedule flag and restart to disable.
 *
 * Tripoli time: reports 08:00–08:59, alert checks hourly 10:00–18:00
 * (first ten minutes). At most one alert digest per local day. No backfill.
 * Inspect whatsapp_owner_deliveries after failures. Never auto-release a claim
 * because QR may already have sent text or part of a multi-file report.
 */
import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { branchOptions } from "@/lib/whatsapp-branch-dialogue-policy";
import { ownerFinance } from "@/lib/whatsapp-owner-finance";
import { periodReport } from "@/lib/whatsapp-period-report";
import { qrStatus, sendQrReport } from "@/lib/whatsapp-qr-runtime";
import type { ReportExport } from "@/lib/whatsapp-report-export";
import { canRunCommand, normalizePhone } from "@/lib/whatsapp-report-policy";

type Job = "lastWeek" | "month" | "lastMonth" | "alerts";
type Db = ReturnType<typeof createAdminClient>;
const table = "whatsapp_owner_deliveries";
const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Tripoli", weekday: "short", year: "numeric", month: "2-digit",
  day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function ownerScheduleWindow(now: Date) {
  const parts = Object.fromEntries(clock.formatToParts(now).map(p => [p.type, p.value]));
  const today = [parts.year, parts.month, parts.day].join("-");
  const jobs: Job[] = [];
  if (parts.hour === "08") {
    if (parts.weekday === "Sat") jobs.push("lastWeek");
    if (parts.day === "15") jobs.push("month");
    if (parts.day === "01") jobs.push("lastMonth");
  }
  if (parts.hour >= "10" && parts.hour <= "18" && parts.minute < "10" &&
      process.env.WHATSAPP_OWNER_ALERTS === "true") jobs.push("alerts");
  return { today, jobs, hour: parts.hour };
}

function enabled() {
  return process.env.WHATSAPP_OWNER_SCHEDULE === "true" &&
    process.env.WHATSAPP_QR_ALLOWED === "true" &&
    process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED === "true" &&
    process.env.NEXT_PHASE !== "phase-production-build";
}

async function destination(db: Db, job: Job) {
  const [settings, owner, commands] = await Promise.all([
    db.from("whatsapp_report_settings").select("provider,enabled").eq("id", true).single(),
    db.from("whatsapp_report_users").select("id,phone,enabled,branch_id,allowed_commands")
      .eq("owner_mode", true).eq("enabled", true).eq("branch_id", "holding").eq("greet_summary", true).maybeSingle(),
    db.from("whatsapp_report_commands").select("phrase,report_key,branch_id,enabled").eq("enabled", true),
  ]);
  if (settings.error || owner.error || commands.error) throw Error("Owner authorization unavailable");
  const user = owner.data;
  if (!settings.data?.enabled || settings.data.provider !== "qr" || !user?.phone ||
      normalizePhone(user.phone) !== user.phone || !Array.isArray(user.allowed_commands)) return null;

  const grants = new Map<string, Set<string>>();
  for (const command of commands.data ?? []) {
    const { report_key: key, branch_id: id } = command;
    if (job !== "alerts" && key !== "sales_center") continue;
    if (!branchOptions.some(branch => branch.id === id) || !canRunCommand(user, command)) continue;
    if (!grants.has(key)) grants.set(key, new Set());
    grants.get(key)!.add(id);
  }
  if (!grants.size) return null;
  // Canonical order makes the second authorization independent of SQL row order.
  const access: Record<string, string[]> = Object.fromEntries(
    [...grants.keys()].sort().map(key => [key, [...grants.get(key)!].sort()]),
  );
  return { id: user.id, phone: user.phone, access };
}

async function deliver(db: Db, today: string, job: Job) {
  const target = await destination(db, job);
  if (!target) return;
  const authorization = JSON.stringify(target);
  let report: ReportExport | undefined;
  let text: string;
  if (job === "alerts") {
    text = (await ownerFinance(target.access, "alerts", today)).trim();
    if (!text) return;
  } else {
    report = await periodReport(target.access.sales_center, job, today);
    text = report.summary.join("\n");
  }

  const slot = { local_date: today, job };
  const claim = await db.from(table).upsert(slot, {
    onConflict: "local_date,job", ignoreDuplicates: true,
  }).select("job").maybeSingle();
  if (claim.error) throw Error("Owner claim unavailable");
  if (!claim.data) return;

  let status = "cancelled";
  try {
    const current = await destination(db, job);
    const window = ownerScheduleWindow(new Date());
    if (!current || JSON.stringify(current) !== authorization || !enabled() ||
        window.today !== today || !window.jobs.includes(job) || qrStatus().status !== "connected") return;
    status = "failed";
    await sendQrReport(current.phone, text, report);
    status = "sent";
  } finally {
    const result = await db.from(table).update({ status }).match(slot);
    if (result.error) console.error("Owner delivery status unavailable.");
  }
}

const holder = globalThis as typeof globalThis & { ownerScheduleTimer?: ReturnType<typeof setInterval> };

export function startOwnerSchedule() {
  if (!enabled() || holder.ownerScheduleTimer) return;
  let busy = false;
  let lastAlertCheck = "";
  async function tick() {
    if (busy || !enabled()) return;
    const { today, jobs, hour } = ownerScheduleWindow(new Date());
    const check = today + hour;
    if (!jobs.length || (jobs.includes("alerts") && lastAlertCheck === check) ||
        qrStatus().status !== "connected") return;
    busy = true;
    try {
      const db = createAdminClient();
      const previous = await db.from(table).select("job").eq("local_date", today);
      if (previous.error) throw Error("Owner history unavailable");
      for (const job of jobs) {
        if (job === "alerts") lastAlertCheck = check;
        if (previous.data?.some(row => row.job === job)) continue;
        try {
          if (process.env.WHATSAPP_MANAGER_DEBT === "true") {
            await (await import("./whatsapp-report-queue")).serializeReport(() => deliver(db, today, job));
          } else await deliver(db, today, job);
        } catch {
          console.error("Owner delivery failed.", job);
        }
      }
    } catch {
      console.error("Owner schedule unavailable.");
    } finally {
      busy = false;
    }
  }
  holder.ownerScheduleTimer = setInterval(tick, 60_000);
  holder.ownerScheduleTimer.unref();
  void tick();
}

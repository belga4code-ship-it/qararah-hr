import "server-only";
import { customerDailyReport, dailyReportDate } from "./whatsapp-customer-daily";
import type { ReportExport } from "./whatsapp-report-export";
import { createHash } from "node:crypto";
import { createAdminClient } from "./supabase/admin";
import { branchConnections, type ErpConnection } from "./erpnext-sales";
import { qrStatus, sendQrReport } from "./whatsapp-qr-runtime";
import { customerTrialRecipient } from "./whatsapp-owner";
import { canRunCommand } from "./whatsapp-report-policy";
import { tripoliDate } from "./qararah-exchange";
import { shift } from "./sales-command";
import { approvedCustomerGroups } from "./rep-performance";
import { customerSource } from "./whatsapp-customer-source";
import {
  customerSample,
  saleAlert,
  receiptAlert,
  agedInvoices,
  daysOpen,
  money,
  type Sale,
} from "./whatsapp-customer-events";

type Db = ReturnType<typeof createAdminClient>;
type Target = { id: string; phone: string; branches: Set<string> };
const logs = "whatsapp_report_logs";
const prefix = "customer-alert:v1:";
const permissions = ["sales_center", "receivables", "customer_group_collections"];
async function destination(db: Db): Promise<Target | null> {
  const [settings, users, commands] = await Promise.all([
    db.from("whatsapp_report_settings").select("enabled,provider").eq("id", true).single(),
    db
      .from("whatsapp_report_users")
      .select("id,phone,enabled,branch_id,allowed_commands")
      .eq("enabled", true)
      .eq("branch_id", "holding")
      .eq("simplified_reports", true)
      .eq("owner_mode", false),
    db.from("whatsapp_report_commands").select("phrase,branch_id,enabled,report_key").eq("enabled", true),
  ]);
  if (
    settings.error ||
    users.error ||
    commands.error ||
    !settings.data?.enabled ||
    settings.data.provider !== "qr"
  )
    return null;
  const user = users.data?.find((u) => customerTrialRecipient(u.phone, u.id));
  if (!user) return null;
  const allowed = (commands.data ?? []).filter((c) => canRunCommand(user, c));
  const branches = new Set<string>();
  for (const c of allowed)
    if (
      permissions.every((k) =>
        allowed.some((other) => other.branch_id === c.branch_id && other.report_key === k),
      )
    )
      branches.add(c.branch_id);
  return branches.size ? { id: user.id, phone: user.phone, branches } : null;
}
async function seen(db: Db, keys: string[]) {
  const known = new Set<string>();
  for (let i = 0; i < keys.length; i += 40) {
    const { data, error } = await db
      .from(logs)
      .select("message_id")
      .in("message_id", keys.slice(i, i + 40));
    if (error) throw Error("Alert history unavailable");
    for (const row of data ?? []) known.add(row.message_id);
  }
  return known;
}
function record(target: Target, key: string, branch: string | null, status: string) {
  return {
    message_id: key,
    sender: target.phone,
    branch_id: branch,
    report_key: "customer_alert",
    source: branch ? "ERPNext" : "demo",
    command_text: branch ? "متابعة العملاء" : "نموذج إشعارات العملاء",
    status,
  };
}
async function deliver(
  db: Db,
  target: Target,
  key: string,
  branch: string | null,
  text: string,
  report?: ReportExport,
  previewRequestId?: string,
) {
  const current = await destination(db);
  if (
    !current ||
    current.id !== target.id ||
    current.phone !== target.phone ||
    (branch && !current.branches.has(branch)) ||
    (report && [...target.branches].some((id) => !current.branches.has(id))) ||
    qrStatus().status !== "connected"
  )
    throw Error("Alert destination unavailable");
  // Persist before handing off. An ambiguous QR failure must not resend a financial notice.
  const entry = record(target, key, branch, "received");
  if (report) {
    entry.source = "ERPNext";
    entry.command_text = "حركة العملاء اليومية";
  }
  const claim = previewRequestId
    ? db
        .from(logs)
        .update({ send_status: "sending" })
        .eq("id", previewRequestId)
        .eq("message_id", key)
        .eq("sender", current.phone)
        .eq("report_key", "customer_preview")
        .eq("status", "received")
        .eq("send_status", "not_sent")
    : db.from(logs).upsert(entry, { onConflict: "message_id", ignoreDuplicates: true });
  const { data, error } = await claim.select("id").maybeSingle();
  if (error) throw Error("Alert claim failed");
  if (!data) return;
  let sent = false;
  try {
    await sendQrReport(current.phone, text, report, previewRequestId);
    sent = true;
  } finally {
    const r = await db
      .from(logs)
      .update({ status: sent ? "success" : "failed", send_status: sent ? "sent" : "failed" })
      .eq("id", data.id);
    if (r.error) console.error("Customer alert status unavailable");
  }
}
async function monitor(db: Db, target: Target, c: ErpConnection, today: string, daily: boolean) {
  const api = customerSource(c, today);
  const base = prefix + c.id + ":";
  const dailyKey = base + "age:" + today;
  let snapshot: Promise<Sale[]> | undefined;
  const open = () => (snapshot ??= api.open());
  // Seed independent streams to avoid replaying yesterday's transactions on first deployment.
  for (const kind of ["sale", "receipt"] as const) {
    try {
      const marker = base + kind + ":ready";
      const docs = kind === "sale" ? await api.recent() : await api.receipts();
      const events = docs.map((doc) => ({
        doc,
        key: base + kind + ":" + createHash("sha256").update(doc.name).digest("hex"),
      }));
      const known = await seen(db, [marker, ...events.map((e) => e.key)]);
      const pending = events.filter((e) => !known.has(e.key));
      const seed = !known.has(marker);
      const ignored: string[] = [];
      if (seed) ignored.push(...pending.map((e) => e.key));
      else
        for (const { doc, key } of pending) {
          let text = "";
          if ("customer" in doc) {
            const first = await api.first(doc);
            const older = first
              ? []
              : (await open()).filter(
                  (i) => i.customer === doc.customer && i.name !== doc.name && daysOpen(i, today) >= 30,
                );
            const groups = approvedCustomerGroups(c.id);
            text = saleAlert(
              c.name,
              doc,
              first,
              older,
              Object.hasOwn(groups, doc.customer_group) ? groups[doc.customer_group] : undefined,
            );
          } else text = receiptAlert(c.name, doc, await open().catch(() => null));
          if (text) await deliver(db, target, key, c.id, text);
          else ignored.push(key);
        }
      if (seed) ignored.push(marker);
      if (ignored.length) {
        const r = await db.from(logs).upsert(
          ignored.map((k) => record(target, k, c.id, "ignored")),
          { onConflict: "message_id", ignoreDuplicates: true },
        );
        if (r.error) throw Error("Alert baseline failed");
      }
    } catch {
      console.error("Customer alert stream unavailable", c.id, kind);
    }
  }
  if (!daily || (await seen(db, [dailyKey])).has(dailyKey)) return;
  const aged = agedInvoices(await open(), today);
  const yesterday = shift(today, -1);
  const paid = new Map<string, number>();
  for (const r of await api.receipts())
    if (r.posting_date === yesterday)
      paid.set(r.paid_from_account_currency, (paid.get(r.paid_from_account_currency) ?? 0) + r.paid_amount);
  const summary = [
    "📋 *متابعة العملاء · " + c.name + "*",
    today,
    "سندات قبض أمس · " + ([...paid].map(([unit, sum]) => money(sum, unit)).join(" | ") || "لا توجد"),
    "*أعمار الفواتير المفتوحة من تاريخ البيع*",
    ...(aged.totals.length ? aged.totals : ["لا توجد فواتير مفتوحة بعمر 30 يوم أو أكثر"]),
    ...(aged.lines.length ? ["", "*بلغت اليوم حد المتابعة*", ...aged.lines] : []),
  ];
  await deliver(db, target, dailyKey, c.id, summary.join("\n"));
}
export async function checkCustomerAlerts(now = new Date()) {
  const mode = process.env.WHATSAPP_CUSTOMER_ALERTS;
  if (
    (mode !== "sample" && mode !== "true" && mode !== "daily") ||
    process.env.WHATSAPP_QR_ALLOWED !== "true" ||
    qrStatus().status !== "connected"
  )
    return;
  const db = createAdminClient();
  let day = mode === "daily" ? dailyReportDate(now) : null;
  let dailyKey = prefix + "daily:" + day;
  let preview: { id: string; sender: string } | undefined;
  if (mode === "daily" && (!day || (await seen(db, [dailyKey])).has(dailyKey))) {
    // Only a private, explicitly queued request for the previous Tripoli day.
    // No public endpoint, arbitrary date, recipient override or automatic replay.
    day = shift(tripoliDate(), -1);
    dailyKey = prefix + "preview:" + day;
    // A separately authorized recovery has its own unique claim. Never reset a prior attempt.
    const recoveryKey = dailyKey + ":recovery";
    const previewKeys = [dailyKey, recoveryKey];
    // One approved lightweight report only. Expires when Tripoli's date changes.
    if (day === "2026-12-27") previewKeys.push(dailyKey + ":light-b39f107");
    const { data, error } = await db
      .from(logs)
      .select("id,sender,message_id")
      .in("message_id", previewKeys)
      .eq("report_key", "customer_preview")
      .eq("status", "received")
      .eq("send_status", "not_sent")
      .maybeSingle();
    if (error || !data) return;
    dailyKey = data.message_id;
    preview = data;
  }
  const target = await destination(db);
  if (!target || (preview && preview.sender !== target.phone)) return;
  const demo = prefix + "sample";
  if (!day && !(await seen(db, [demo])).has(demo)) await deliver(db, target, demo, null, customerSample());
  if (
    mode === "sample" ||
    !(
      process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED === "true" ||
      process.env.WHATSAPP_ALLOW_ELEVATED_ERP_PILOT === "true"
    )
  )
    return;
  if (day) {
    const { report, message } = await customerDailyReport(await branchConnections(), target.branches, day);
    if (preview) report.title = "معاينة · " + report.title;
    const text = [
      preview ? "📋 *تجربة ببيانات حقيقية · حركة العملاء*" : "📋 *قرارة 365 · حركة العملاء*",
      day,
      ...message,
    ].join("\n");
    await deliver(db, target, dailyKey, null, text, report, preview?.id);
    return;
  }
  const today = tripoliDate();
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Africa/Tripoli",
      hour: "2-digit",
      hourCycle: "h23",
    }).format(now),
  );
  const configs = (await branchConnections()).filter(
    (c) => target.branches.has(c.id) && c.key && c.secret && c.company,
  );
  const queue = configs.values();
  async function worker(recipient: Target) {
    for (const c of queue) {
      try {
        await monitor(db, recipient, c, today, hour >= 9 && hour < 20);
      } catch {
        console.error("Customer alert summary unavailable", c.id);
      }
    }
  }
  await Promise.all([worker(target), worker(target)]);
}
export function startCustomerAlerts() {
  const state = globalThis as typeof globalThis & { __customerAlerts?: boolean };
  if (state.__customerAlerts) return;
  state.__customerAlerts = true;
  async function tick() {
    try {
      if (process.env.WHATSAPP_MANAGER_DEBT === "true") {
        await (await import("./whatsapp-report-queue")).serializeReport(() => checkCustomerAlerts());
      } else await checkCustomerAlerts();
    } catch {
      console.error("Customer alert check unavailable");
    } finally {
      const delay =
        process.env.WHATSAPP_CUSTOMER_ALERTS === "daily"
          ? 60000 - (Date.now() % 60000)
          : qrStatus().status === "connected"
            ? 300000
            : 30000;
      setTimeout(tick, delay).unref();
    }
  }
  setTimeout(tick, process.env.WHATSAPP_CUSTOMER_ALERTS === "daily" ? 1000 : 20000).unref();
}

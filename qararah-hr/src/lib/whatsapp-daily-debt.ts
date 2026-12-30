import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchCustomerGroupCollections, type CustomerGroupCollectionsReport } from "./erpnext-group-collections";
import { branchOptions } from "./whatsapp-branch-dialogue-policy";
import { approvedCustomerGroups } from "./rep-performance";
import { tripoliDate } from "./qararah-exchange";
import { qrStatus, sendQrReport } from "./whatsapp-qr-runtime";
import type { ReportExport } from "./whatsapp-report-export";

const job = "daily_debt";
const command = "مديونية الفروع اليومية";
const source = "ERPNext · تحليل المدينين قرارة";
const amount = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });
const localTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Tripoli", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function dailyDebtDate(now: Date) {
  const fields = Object.fromEntries(localTime.formatToParts(now).map(part => [part.type, part.value]));
  if (fields.hour !== "09" || Number(fields.minute) >= 15) return null;
  return [fields.year, fields.month, fields.day].join("-");
}

type GroupDebtRow = [branch: string, group: string, currency: string, balance: number];
type BranchDebtRow = [branch: string, currency: string, balance: number | null, status: string];
type DailyDebtReport = Omit<ReportExport, "rows"> & { rows: GroupDebtRow[] };

export function dailyDebtReport(date: string, results: ReadonlyMap<string, CustomerGroupCollectionsReport>): DailyDebtReport {
  const rows: GroupDebtRow[] = [];
  const branchRows: BranchDebtRow[] = [];
  const summary: string[] = [];
  const grandTotals = new Map<string, number>();
  let unclassifiedCurrency = false;
  for (const branch of branchOptions) {
    const report = results.get(branch.id);
    if (!report) {
      branchRows.push([branch.label, "", null, "غير متاح"]);
      continue;
    }
    const totals = new Map<string, number>();
    const approved = approvedCustomerGroups(branch.id);
    for (const { group, currency, closingDebt } of report.rows) {
      const code = currency.trim().toUpperCase() || "عملة غير محددة";
      // Reconcile every group to the ledger, but disclose only verified rep groups in the detail.
      totals.set(code, (totals.get(code) ?? 0) + closingDebt);
      if (Object.hasOwn(approved, group)) rows.push([report.branch, approved[group], code, closingDebt]);
    }
    if (totals.size === 0) {
      branchRows.push([report.branch, "", 0, "متاح"]);
    }
    for (const [currency, total] of totals) {
      branchRows.push([report.branch, currency, total, "متاح"]);
      if (/^[A-Z]{3}$/.test(currency)) grandTotals.set(currency, (grandTotals.get(currency) ?? 0) + total);
      else unclassifiedCurrency ||= total > 0;
    }
  }
  rows.sort((a, b) => a[2].localeCompare(b[2]) || b[3] - a[3] || a[0].localeCompare(b[0], "ar") ||
    a[1].localeCompare(b[1], "ar"));
  branchRows.sort((a, b) => Number(a[2] === null) - Number(b[2] === null) ||
    (a[1] || "ZZZ").localeCompare(b[1] || "ZZZ") || (b[2] ?? 0) - (a[2] ?? 0) ||
    a[0].localeCompare(b[0], "ar"));
  summary.push("*مديونية الفروع*");
  for (const [branch, currency, balance] of branchRows) {
    summary.push(branch + " · " + (balance === null ? "غير متاح" : [amount.format(balance), currency].filter(Boolean).join(" ")));
  }
  const complete = results.size === branchOptions.length;
  const totalLabel = complete ? "إجمالي المديونية" : "إجمالي الفروع المتاحة";
  for (const [currency, total] of grandTotals) {
    summary.push(totalLabel + " · " + amount.format(total) + " " + currency);
  }
  if (!complete) summary.push("التغطية " + results.size + " من " + branchOptions.length + " فروع.");
  if (unclassifiedCurrency) summary.push("أرصدة العملة غير المحددة معروضة لكل فرع على حدة.");
  summary.push("إجماليات الفروع تشمل كل المجموعات. التفاصيل لمجموعات المندوبين المعتمدة فقط.");
  return {
    key: job, branchId: "all", branch: "فروع قرارة", title: command, period: date,
    source, updatedAt: new Date().toISOString(), summary, formats: ["excel"], excelDecimalAmounts: true,
    columns: ["الفرع", "مجموعة المندوب", "العملة", "المديونية"],
    rows,
    sections: [{
      title: "إجماليات الفروع",
      columns: ["الفرع", "العملة", "المديونية", "حالة المصدر"],
      rows: branchRows,
    }],
    notes: ["الرصيد القائم حسب مجموعة العميل الحالية. الأرصدة المدينة مجمّعة حسب العملة."],
  };
}

async function loadReport(date: string) {
  const [year, month] = date.split("-").map(Number);
  const results = new Map<string, CustomerGroupCollectionsReport>();
  for (let offset = 0; offset < branchOptions.length; offset += 2) {
    const branches = branchOptions.slice(offset, offset + 2);
    const reports = await Promise.allSettled(branches.map(({ id }) =>
      fetchCustomerGroupCollections(id, year, month, { from: date, asOf: date }),
    ));
    for (const [index, report] of reports.entries()) {
      if (report.status === "fulfilled") results.set(branches[index].id, report.value);
    }
  }
  return results.size ? dailyDebtReport(date, results) : null;
}

type Recipient = { user_id: string; phone: string };
type Account = { id: string; phone: string; name: string };
type Db = ReturnType<typeof createAdminClient>;

function erpAvailable() {
  return process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED === "true" ||
    process.env.WHATSAPP_ALLOW_ELEVATED_ERP_PILOT === "true";
}

export function debtMessage(report: DailyDebtReport, title = report.title) {
  const lines = ["*" + title + "*", "الرصيد بتاريخ " + report.period, ...report.summary];
  let currentCurrency: string | null = null;
  for (const [branch, group, currency, balance] of report.rows) {
    if (currency !== currentCurrency) {
      lines.push("", "*مديونية مجموعات المندوبين · " + currency + "*");
      currentCurrency = currency;
    }
    lines.push(amount.format(balance) + " · " + group + " (" + branch + ")");
  }
  if (!report.rows.length) lines.push("", "لا توجد مجموعات مندوبين معتمدة في البيانات المتاحة.");
  return lines.join("\n");
}

function matchesRecipient(recipient: Recipient, account?: Account): account is Account {
  return !!account && (account.phone === recipient.phone || account.phone === recipient.phone + "0");
}

async function activeRecipients(db: Db, date: string) {
  const { data: rows, error: scheduleError } = await db.from("whatsapp_daily_debt_recipients")
    .select("user_id,phone").eq("enabled", true).lte("starts_on", date);
  if (scheduleError) throw Error("Daily debt schedule unavailable");
  if (!rows?.length) return [];
  const { data: users, error: usersError } = await db.from("whatsapp_report_users")
    .select("id,phone,name").eq("enabled", true).in("id", rows.map(row => row.user_id));
  if (usersError) throw Error("Daily debt recipients unavailable");
  return rows.filter(recipient => matchesRecipient(recipient, users?.find(user => user.id === recipient.user_id)));
}

const deliveryKey = (date: string, recipient: Recipient) => job + ":" + date + ":" + recipient.user_id;

// Called only from the authenticated dashboard. It does not use or claim the daily delivery slot.
export async function previewDailyDebt(phone: string) {
  const date = tripoliDate();
  const db = createAdminClient();
  const recipient = (await activeRecipients(db, date)).find(row => row.phone === phone);
  if (!recipient) return null;
  const { data: account, error } = await db.from("whatsapp_report_users").select("name,phone,id")
    .eq("id", recipient.user_id).eq("enabled", true).eq("branch_id", "holding").maybeSingle();
  if (error) throw Error("تعذر التحقق من رقم الاختبار.");
  if (!account || !matchesRecipient(recipient, account)) return null;
  if (!erpAvailable()) throw Error("اتصال تقارير واتساب بـERPNext غير مفعّل.");
  const document = await loadReport(date);
  if (!document) throw Error("تعذّر استخراج تقرير المديونية من ERPNext.");
  return {
    status: "success" as const, userName: account.name, reportKey: job,
    branch: null, source, document, text: debtMessage(document, "اختبار · " + command),
  };
}

async function deliver(date: string) {
  if (qrStatus().status !== "connected") return false;
  if (!erpAvailable()) return false;
  const db = createAdminClient();
  const { data: settings, error: settingsError } = await db.from("whatsapp_report_settings")
    .select("provider,enabled").eq("id", true).single();
  if (settingsError || !settings?.enabled || settings.provider !== "qr") return false;
  const recipients = await activeRecipients(db, date);
  if (!recipients.length) return true;
  const { data: previous, error: previousError } = await db.from("whatsapp_report_logs")
    .select("message_id").in("message_id", recipients.map(recipient => deliveryKey(date, recipient)));
  if (previousError) throw Error("Daily debt delivery history unavailable");
  const sent = new Set(previous?.map(record => record.message_id));
  if (recipients.every(recipient => sent.has(deliveryKey(date, recipient)))) return true;
  const report = await loadReport(date);
  if (!report || dailyDebtDate(new Date()) !== date || qrStatus().status !== "connected") return false;
  const message = debtMessage(report);
  // Re-read the approved destinations just before sending, in case access changed during the ERP reads.
  for (const recipient of await activeRecipients(db, date)) {
    const key = deliveryKey(date, recipient);
    if (sent.has(key)) continue;
    const { data: claim, error: claimError } = await db.from("whatsapp_report_logs").upsert({
      message_id: key, sender: recipient.phone, command_text: command,
      report_key: job, source: "ERPNext", status: "received",
    }, { onConflict: "message_id", ignoreDuplicates: true }).select("id").maybeSingle();
    if (claimError) throw Error("Daily debt delivery could not be claimed");
    if (!claim) continue;
    let delivered = false;
    try {
      await sendQrReport(recipient.phone, message, report);
      delivered = true;
    } catch {
      // A send can fail after handing off the text. Keep the claim to prevent duplicate messages.
    }
    const { error } = await db.from("whatsapp_report_logs").update({
      status: delivered ? "success" : "failed", send_status: delivered ? "sent" : "failed",
      error: delivered ? null : "تعذر إكمال إرسال تقرير المديونية اليومي.",
    }).eq("id", claim.id);
    if (error) console.error("Daily debt delivery status unavailable.");
  }
  return true;
}

const holder = globalThis as typeof globalThis & { qararahDailyDebtTimer?: ReturnType<typeof setInterval> };

export function startDailyDebtSchedule() {
  if (holder.qararahDailyDebtTimer) return;
  let handling = false;
  let finishedDate: string | null = null;
  const tick = async () => {
    const date = dailyDebtDate(new Date());
    if (!date || handling || date === finishedDate) return;
    handling = true;
    try {
      const delivered = process.env.WHATSAPP_MANAGER_DEBT === "true"
        ? await (await import("./whatsapp-report-queue")).serializeReport(() => deliver(date))
        : await deliver(date);
      if (delivered) finishedDate = date;
    } catch {
      console.error("Daily debt report preparation failed.");
    } finally {
      handling = false;
    }
  };
  holder.qararahDailyDebtTimer = setInterval(() => void tick(), 30_000);
  holder.qararahDailyDebtTimer.unref();
  console.info("Daily debt schedule active at 09:00 Africa/Tripoli.");
  void tick();
}

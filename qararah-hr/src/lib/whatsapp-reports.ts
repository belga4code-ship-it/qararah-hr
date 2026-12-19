import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { tripoliDate } from "@/lib/qararah-exchange";
import { fetchSalesReport } from "@/lib/erpnext-sales";
import { fetchDebts } from "@/lib/erpnext-debts";
import { fetchPayables } from "@/lib/erpnext-payables";
import { salesFromDrive, debtsFromDrive, payablesFromDrive } from "@/lib/qararah-drive-fallback";
import { allowedReportCommands, canRunCommand, isHelpCommand, normalizeCommand, normalizePhone } from "@/lib/whatsapp-report-policy";

export { normalizePhone, normalizeCommand } from "@/lib/whatsapp-report-policy";

export function validMetaSignature(body: string, signature: string | null) {
  const secret = process.env.WHATSAPP_META_APP_SECRET;
  if (!secret || !signature?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", secret).update(body).digest("hex");
  const received = signature.slice(7);
  return received.length === expected.length && timingSafeEqual(Buffer.from(received), Buffer.from(expected));
}

async function withFallback<T>(live: () => Promise<T>, drive: () => Promise<{ payload: T; snapshot: { fetchedAt: string } }>) {
  try { return { data: await live(), source: "ERPNext", savedAt: new Date().toISOString() }; }
  catch { const result = await drive(); return { data: result.payload, source: "Google Drive", savedAt: result.snapshot.fetchedAt }; }
}

export async function buildBranchManagerReport(branch: string) {
  if (process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED !== "true" &&
      process.env.WHATSAPP_ALLOW_ELEVATED_ERP_PILOT !== "true")
    throw new Error("إذن استخدام اتصال ERP للتجربة غير مفعّل.");
  const to = tripoliDate();
  const from = `${to.slice(0, 7)}-01`;
  const filters = { branch, from, to, group: "Item Group", measure: "Value" };
  const sales = await withFallback(() => fetchSalesReport(filters), () => salesFromDrive(filters));
  const total = sales.data.rows.filter(row => !Number(row.indent) && row.entity)
    .reduce((sum, row) => sum + (Number(row.total) || 0), 0);
  if (!Number.isFinite(total)) throw new Error("قيمة المبيعات غير صالحة.");
  const money = (value: number) => new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 2 }).format(value);
  const lines = [`📊 تقرير فرع ${sales.data.branchName}`, `الفترة: ${from} إلى ${to}`,
    `المبيعات: ${money(total)} بعملة الشركة`];
  const sources = [sales.source];
  const freshness = [`المبيعات: ${sales.source} (${sales.savedAt})`];
  const unavailable: string[] = [];
  const sections = await Promise.allSettled([
    withFallback(() => fetchDebts(branch, to), () => debtsFromDrive(branch, to)),
    withFallback(() => fetchPayables(branch, to), () => payablesFromDrive(branch, to)),
  ]);
  const debts = sections[0];
  if (debts.status === "fulfilled") {
    const sums = new Map<string, number>();
    for (const row of debts.value.data.rows) sums.set(row.currency, (sums.get(row.currency) || 0) + row.balance);
    for (const [currency, amount] of sums) lines.push(`الذمم المدينة: ${money(amount)} ${currency}`);
    if (!sums.size) lines.push("الذمم المدينة: لا توجد أرصدة ظاهرة");
    freshness.push(`الذمم المدينة: ${debts.value.source} (${debts.value.savedAt})`);
    sources.push(debts.value.source);
  } else unavailable.push("الذمم المدينة");
  const payables = sections[1];
  if (payables.status === "fulfilled") {
    const sums = new Map<string, number>();
    for (const row of payables.value.data.rows) if (row.balance > 0)
      sums.set(row.currency, (sums.get(row.currency) || 0) + row.balance);
    for (const [currency, amount] of sums) lines.push(`الذمم الدائنة: ${money(amount)} ${currency}`);
    if (!sums.size) lines.push("الذمم الدائنة: لا توجد أرصدة ظاهرة");
    freshness.push(`الذمم الدائنة: ${payables.value.source} (${payables.value.savedAt})`);
    sources.push(payables.value.source);
  } else unavailable.push("الذمم الدائنة");
  if (unavailable.length) lines.push(`غير متاح حاليًا: ${unavailable.join("، ")}`);
  lines.push("", `مصدر البيانات وآخر تحديث:\n${freshness.join("\n")}`,
    "ملخص نصي؛ التفاصيل الكاملة في تقرير المدير داخل HR.");
  return { text: lines.join("\n"), source: [...new Set(sources)].join(" + ") };
}

export async function evaluateReportRequest(sender: string, phrase: string) {
  const db = createAdminClient();
  const phone = normalizePhone(sender);
  const commandText = normalizeCommand(phrase);
  const { data: user, error: userError } = await db.from("whatsapp_report_users").select("name,branch_id,enabled,allowed_commands")
    .eq("phone", phone || "invalid").maybeSingle();
  if (userError) throw userError;
  if (!user?.enabled) return { status: "denied" as const, userName: null, reportKey: null, branch: null, source: null, text: "" };
  const { data: commands, error: commandError } = await db.from("whatsapp_report_commands")
    .select("phrase,report_key,branch_id,enabled").eq("enabled", true);
  if (commandError) throw commandError;
  if (isHelpCommand(commandText)) {
    const available = allowedReportCommands(user, commands || []);
    const text = available.length ? `الأوامر المتاحة لك:\n${available.map((item, index) => `${index + 1}. ${item}`).join("\n")}\n\nانسخ الأمر وأرسله كما هو.`
      : "لا توجد تقارير مفعّلة لهذا الرقم حاليًا.";
    return { status: "success" as const, userName: user.name, reportKey: "help", branch: null, source: null, text };
  }
  const command = commands?.find(row => normalizeCommand(row.phrase) === commandText);
  if (!command) return { status: "ignored" as const, userName: user.name, reportKey: null, branch: null, source: null, text: "" };
  if (!canRunCommand(user, command))
    return { status: "denied" as const, userName: user.name, reportKey: command.report_key, branch: command.branch_id, source: null, text: "" };
  if (command.report_key !== "branch_manager") throw new Error("نوع التقرير غير مدعوم.");
  const result = await buildBranchManagerReport(command.branch_id);
  return { status: "success" as const, userName: user.name, reportKey: command.report_key,
    branch: command.branch_id, source: result.source, text: result.text };
}

export async function sendWhatsAppText(to: string, body: string) {
  const token = process.env.WHATSAPP_CLOUD_TOKEN;
  const id = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !id) throw new Error("بيانات WhatsApp Cloud API غير مكتملة.");
  const response = await fetch(`https://graph.facebook.com/v23.0/${encodeURIComponent(id)}/messages`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to: to.replace(/^\+/, ""), type: "text", text: { body } }),
    cache: "no-store", signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`تعذر إرسال واتساب (HTTP ${response.status}).`);
}

import { canViewQararahReports } from "@/lib/qararah-report-access";
import { branchConnections, fetchSalesReport, validateSalesFilters } from "@/lib/erpnext-sales";
import { stockRequest } from "@/lib/erpnext-stock";

export const maxDuration = 180;

type Comparison = { label: string; status: "match" | "difference" | "unavailable";
  shown: number | null; erp: number | null; detail?: string };

function compare(label: string, shown: number | null, erp: number): Comparison {
  if (shown === null) return { label, status: "unavailable", shown, erp, detail: "القسم غير متاح في تقرير HR." };
  const difference = Math.abs(shown - erp);
  return { label, status: difference <= 0.01 ? "match" : "difference", shown, erp };
}

export async function POST(request: Request) {
  if (!await canViewQararahReports()) return Response.json({ error: "غير مصرح." }, { status: 403 });
  let input: { branch?: string; from?: string; to?: string; sales?: number | null;
    invoices?: number | null; receivables?: Record<string, number> | null; payables?: Record<string, number> | null };
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    input = parsed as typeof input;
  }
  catch { return Response.json({ error: "طلب المقارنة غير صالح." }, { status: 400 }); }
  const branch = input.branch || "";
  const from = input.from || "";
  const to = input.to || "";
  try { validateSalesFilters({ branch, from, to, group: "Item Group", measure: "Value" }); }
  catch (error) { return Response.json({ error: (error as Error).message }, { status: 400 }); }
  const validNumber = (value: unknown) => value === null ||
    (typeof value === "number" && Number.isFinite(value) && Math.abs(value) < 1e15);
  const validAmounts = (value: unknown) => value === null || value === undefined ||
    (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length <= 20 &&
      Object.entries(value).every(([currency, amount]) => currency.length <= 30 && validNumber(amount)));
  if (!validNumber(input.sales) || !validNumber(input.invoices) ||
      !validAmounts(input.receivables) || !validAmounts(input.payables))
    return Response.json({ error: "قيم المقارنة غير صالحة." }, { status: 400 });
  const company = (await branchConnections()).find(item => item.id === branch)?.company;
  if (!company) return Response.json({ error: "الفرع غير مهيأ." }, { status: 400 });
  const checks: Comparison[] = [];
  try {
    const report = await fetchSalesReport({ branch, from, to, group: "Item Group", measure: "Value" });
    const total = report.rows.filter(row => !Number(row.indent) && row.entity)
      .reduce((sum, row) => sum + (Number(row.total) || 0), 0);
    checks.push(compare("إجمالي المبيعات", input.sales ?? null, total));
  } catch { checks.push({ label: "إجمالي المبيعات", status: "unavailable", shown: input.sales ?? null, erp: null,
    detail: "تعذر التحقق المباشر من ERPNext." }); }
  try {
    const filters = [["Sales Invoice", "company", "=", company], ["Sales Invoice", "docstatus", "=", 1],
      ["Sales Invoice", "is_return", "=", 0], ["Sales Invoice", "posting_date", ">=", from],
      ["Sales Invoice", "posting_date", "<=", to]];
    const result = await stockRequest(branch, "/api/method/frappe.client.get_count", {
      doctype: "Sales Invoice", filters: JSON.stringify(filters),
    }, 25000);
    if (!Number.isFinite(Number(result.message))) throw new Error("عدد الفواتير غير صالح.");
    checks.push(compare("عدد فواتير البيع", input.invoices ?? null, Number(result.message)));
  } catch { checks.push({ label: "عدد فواتير البيع", status: "unavailable", shown: input.invoices ?? null, erp: null,
    detail: "تعذر التحقق المباشر من ERPNext." }); }
  try {
    const result = await stockRequest(branch, "/api/method/frappe.desk.query_report.run", {
      report_name: "Garrara Customer Ledger Summary", ignore_prepared_report: "1",
      filters: JSON.stringify({ company, from_date: `${to.slice(0, 4)}-01-01`, to_date: to }),
    }, 25000);
    if (!Array.isArray(result.message?.result)) throw new Error("تقرير الذمم غير صالح.");
    const amounts = new Map<string, number>();
    for (const row of result.message.result as Record<string, unknown>[]) {
      if (!row.party) continue;
      const amount = Number(row.closing_balance_in_account_currency ?? row.closing_balance);
      if (!Number.isFinite(amount) || amount <= 0) continue;
      const currency = String(row.account_currency || row.currency || "عملة غير محددة");
      amounts.set(currency, (amounts.get(currency) || 0) + amount);
    }
    for (const currency of new Set([...amounts.keys(), ...Object.keys(input.receivables || {})]))
      checks.push(compare(`الذمم المدينة · ${currency}`, input.receivables?.[currency] ?? null, amounts.get(currency) || 0));
    if (!amounts.size && input.receivables && !Object.keys(input.receivables).length)
      checks.push(compare("الذمم المدينة · الإجمالي", 0, 0));
  } catch { checks.push({ label: "الذمم المدينة", status: "unavailable", shown: null, erp: null,
    detail: "تعذر التحقق المباشر من ERPNext." }); }
  try {
    const result = await stockRequest(branch, "/api/method/frappe.desk.query_report.run", {
      report_name: "Garrara Supplier Ledger Summary", ignore_prepared_report: "1",
      filters: JSON.stringify({ company, from_date: `${to.slice(0, 4)}-01-01`, to_date: to }),
    }, 25000);
    if (!Array.isArray(result.message?.result)) throw new Error("تقرير الموردين غير صالح.");
    const amounts = new Map<string, number>();
    for (const row of result.message.result as Record<string, unknown>[]) {
      if (!row.party) continue;
      const amount = Number(row.closing_balance_in_account_currency ?? row.closing_balance);
      if (!Number.isFinite(amount) || amount <= 0) continue;
      const currency = String(row.account_currency || row.currency || "عملة غير محددة");
      amounts.set(currency, (amounts.get(currency) || 0) + amount);
    }
    for (const currency of new Set([...amounts.keys(), ...Object.keys(input.payables || {})]))
      checks.push(compare(`الذمم الدائنة · ${currency}`, input.payables?.[currency] ?? null, amounts.get(currency) || 0));
    if (!amounts.size && input.payables && !Object.keys(input.payables).length)
      checks.push(compare("الذمم الدائنة · الإجمالي", 0, 0));
  } catch { checks.push({ label: "الذمم الدائنة", status: "unavailable", shown: null, erp: null,
    detail: "تعذر التحقق المباشر من ERPNext." }); }
  const status = checks.some(check => check.status === "difference") ? "difference" :
    checks.every(check => check.status === "match") && checks.length >= 4 ? "match" : "unavailable";
  return Response.json({ status, checkedAt: new Date().toISOString(), checks },
    { headers: { "Cache-Control": "private, no-store" } });
}

import { customerLabel } from "./whatsapp-top-debts";
import { debtDisplay, details, headers, type DetailResult } from "./command-details";
import type { ReportExport } from "./whatsapp-report-export";

export async function readActualDebt(id: string, date: string, restricted = false) {
  const { branchConnections, fetchBranchCompanyCurrency } = await import("./erpnext-sales");
  const { loadDetail } = await import("./erp-command-details");
  const config = (await branchConnections()).find((b) => b.id === id);
  const reader = restricted && config ? (await import("./manager-debt-read")).debtReader(config, date) : undefined;
  const currency = config && (await fetchBranchCompanyCurrency(id, reader));
  if (!config || !currency) throw Error("تعذر تحديد الفرع أو العملة.");
  const data = await loadDetail(
    config,
    "debts",
    "branches",
    { from: date.slice(0, 4) + "-01-01", to: date },
    currency,
    AbortSignal.timeout(180000),
    "", null, reader,
  );
  return { data, name: config.name };
}

export async function fetchActualDebt(id: string, date: string, minimum: number) {
  const {data, name} = await readActualDebt(id, date);
  return actualDebt(data, id, name, date, minimum);
}

export function actualDebt(data: DetailResult, branchId: string, branch: string, date: string, minimum: number) {
  const matches = data.rows
    .filter((r) => r.value > 0 && Math.round(r.value * 1000) >= minimum * 1000)
    .sort((a, b) => b.value - a.value);
  const period = date.slice(0, 4) + "-01-01 — " + date;
  const title = details.debts + " · " + branch;
  const filter = minimum ? "الحد الأدنى " + debtDisplay(minimum) + " " + data.currency : "بدون حد أدنى";
  const total = debtDisplay(matches.reduce((sum, r) => sum + r.value, 0));
  const summary = [
    filter + " · " + matches.length + " حساب مطابق · إجمالي المديونية المطابقة " + total + " " + data.currency,
    ...data.warnings,
  ];
  const text = [title, period, ...summary].join("\n");
  if (!matches.length) return { text: text + "\nما فيش حسابات مطابقة. أرسل «حد 0» لإلغاء الحد." };
  const columns = ["الفرع", ...headers("debts", "branches")];
  const rows = matches.slice(0, 100).map(({ cells }, i) =>
    [branch, customerLabel(String(cells[0] ?? ""), i), ...cells.slice(1)].map(debtDisplay),
  );
  const expanded: ReportExport = {
    key: "actual_debt",
    branchId,
    branch,
    title,
    period,
    columns,
    rows,
    source: "ERPNext",
    updatedAt: new Date().toISOString(),
    formats: ["pdf"],
    summary: ["أعلى " + rows.length + " · " + summary[0], ...data.warnings],
  };
  const visible = rows.slice(0, 20);
  const document: ReportExport = {
    ...expanded,
    key: "actual_debt_preview",
    rows: visible,
    summary: [minimum ? filter : filter + " · " + data.currency],
  };
  const replies = visible.map((row) => columns.map((c, i) => c + " · " + row[i]).join("\n"));
  return { document, expanded, replies, text: text + "\nالصورة لأعلى " + visible.length + " حسب المديونية." };
}

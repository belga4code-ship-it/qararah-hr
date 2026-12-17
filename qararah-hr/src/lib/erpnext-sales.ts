import "server-only";

export const salesGroups = ["Item", "Item Group", "Customer", "Customer Group"] as const;
export type SalesFilters = { from: string; to: string; group: string; measure: string; branch?: string };
export type SalesReport = {
  company: string;
  branchName: string;
  columns: { fieldname: string; label: string; fieldtype?: string }[];
  rows: Record<string, string | number | null>[];
  fetchedAt: string;
  responseMs: number;
  filters: SalesFilters;
};

export function validateSalesFilters(filters: SalesFilters) {
  if (filters.branch && !["holding", "gr", "enbaak", "tameer", "sabaa", "ain_zara", "wadi_al_rabee"].includes(filters.branch)) throw new Error("الفرع المحدد غير متاح.");
  const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  if (!validDate(filters.from) || !validDate(filters.to)) throw new Error("اختر تاريخ بداية ونهاية صحيحين.");
  const days = (Date.parse(filters.to) - Date.parse(filters.from)) / 86400000;
  if (days < 0 || days > 366) throw new Error("اختر فترة مرتبة لا تتجاوز سنة.");
  if (!salesGroups.includes(filters.group as typeof salesGroups[number]) ||
      !["Value", "Quantity"].includes(filters.measure)) throw new Error("خيارات التقرير غير صحيحة.");
}

export function branchConnections() {
  const main = {
    url: process.env.ERPNEXT_MAIN_URL || "https://erp.garrara.ly",
    key: process.env.ERPNEXT_MAIN_API_KEY,
    secret: process.env.ERPNEXT_MAIN_API_SECRET,
  };
  return [
    { ...main, id: "holding", name: "FK القابضة", company: "مجموعة شركات قرارة FK القابظة" },
    { ...main, id: "gr", name: "جي آر الحامية", company: "شركة قرارة الرئيسي مصراته" },
    { id: "enbaak", name: "انباك", company: process.env.ERPNEXT_COMPANY || "شركة قرارة الرئيسي فرع طريق الثمانية",
      url: process.env.ERPNEXT_URL || "https://enbaak.garrara.ly",
      key: process.env.ERPNEXT_API_KEY, secret: process.env.ERPNEXT_API_SECRET },
    { id: "tameer", name: "التعمير", company: "شركة قرارة فرع التعمير",
      url: process.env.ERPNEXT_TAMEER_URL || "https://al-tameer.garrara.ly",
      key: process.env.ERPNEXT_TAMEER_API_KEY, secret: process.env.ERPNEXT_TAMEER_API_SECRET },
    { id: "sabaa", name: "السبعة — بانتظار الربط", company: "", url: "", key: undefined, secret: undefined },
    { id: "ain_zara", name: "عين زارة — بانتظار الربط", company: "", url: "", key: undefined, secret: undefined },
    { id: "wadi_al_rabee", name: "وادي الربيع — بانتظار الربط", company: "", url: "", key: undefined, secret: undefined },
  ];
}

export function salesConnections() {
  return branchConnections().map(({ id, name, company, key, secret }) => ({
    id, name, company, configured: Boolean(key && secret),
  }));
}

export async function fetchSalesReport(filters: SalesFilters): Promise<SalesReport> {
  validateSalesFilters(filters);
  const config = branchConnections().find(branch => branch.id === (filters.branch || "enbaak"));
  if (!config?.key || !config.secret) throw new Error("يلزم إعداد مفاتيح ERPNext لهذا الفرع في متغيرات البيئة على سيرفر HR.");
  const base = new URL(config.url);
  if (base.protocol !== "https:" || base.username || base.password) throw new Error("عنوان ERPNext يحتاج اتصال HTTPS صحيحاً.");
  const url = new URL("/api/method/frappe.desk.query_report.run", base);
  url.searchParams.set("report_name", "Sales Analytics");
  url.searchParams.set("ignore_prepared_report", "1");
  url.searchParams.set("filters", JSON.stringify({
    company: config.company, from_date: filters.from, to_date: filters.to,
    tree_type: filters.group, value_quantity: filters.measure,
    doc_type: "Sales Invoice", range: "Monthly", curves: "all",
    show_aggregate_value_from_subsidiary_companies: 0,
  }));
  const started = Date.now();
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Authorization: `token ${config.key}:${config.secret}` },
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(60000),
    });
  } catch {
    throw new Error("تعذر الوصول إلى ERPNext خلال المهلة. تحقق من السيرفر ثم حاول مجدداً.");
  }
  if (!response.ok) {
    if ([401, 403].includes(response.status)) throw new Error("رفض ERPNext المصادقة أو صلاحية قراءة التقرير.");
    throw new Error(`تعذر تشغيل التقرير في ERPNext (HTTP ${response.status}).`);
  }
  let body;
  try { body = await response.json(); } catch { throw new Error("استجابة ERPNext ليست بيانات تقرير صالحة."); }
  const report = body.message;
  if (!Array.isArray(report?.columns) || !Array.isArray(report?.result)) throw new Error("لم يُرجع ERPNext أعمدة وصفوف التقرير.");
  const columns = report.columns.map((column: Record<string, unknown>) => {
    if (typeof column.fieldname !== "string" || typeof column.label !== "string") throw new Error("تنسيق أعمدة التقرير غير مدعوم.");
    return { fieldname: column.fieldname, label: column.label, fieldtype: String(column.fieldtype || "") };
  });
  const rows = report.result.map((row: Record<string, unknown>) => {
    const clean: Record<string, string | number | null> = {};
    for (const column of columns) {
      const value = row[column.fieldname];
      clean[column.fieldname] = typeof value === "number" || typeof value === "string" ? value : null;
    }
    clean.indent = typeof row.indent === "number" ? row.indent : 0;
    return clean;
  });
  if (filters.group === "Item") {
    if (filters.measure === "Quantity") {
      for (const row of rows) row.sales_quantity = row.total;
    } else {
      const quantities = await fetchSalesReport({ ...filters, measure: "Quantity" });
      const byCode = new Map(quantities.rows.map(row => [String(row.entity), row.total]));
      for (const row of rows) row.sales_quantity = byCode.get(String(row.entity)) ?? null;
    }
  }
  return { company: config.company, branchName: config.name, columns, rows, fetchedAt: new Date().toISOString(),
    responseMs: Date.now() - started, filters };
}

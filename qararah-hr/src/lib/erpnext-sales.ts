import "server-only";
import { decryptErpCredential, readStoredErpConnections, writeStoredErpConnections,
  type StoredErpConnection } from "./erpnext-connection-store";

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
  if (filters.branch && !isSalesBranch(filters.branch)) throw new Error("الفرع المحدد غير متاح.");
  const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  if (!validDate(filters.from) || !validDate(filters.to)) throw new Error("اختر تاريخ بداية ونهاية صحيحين.");
  const days = (Date.parse(filters.to) - Date.parse(filters.from)) / 86400000;
  if (days < 0 || days > 366) throw new Error("اختر فترة مرتبة لا تتجاوز سنة.");
  if (!salesGroups.includes(filters.group as typeof salesGroups[number]) ||
      !["Value", "Quantity"].includes(filters.measure)) throw new Error("خيارات التقرير غير صحيحة.");
}

export type ErpConnection = { id: string; name: string; company: string; url: string;
  key?: string; secret?: string; source: "environment" | "saved"; updatedAt: string | null };

function environmentConnections(): ErpConnection[] {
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
    { id: "sabaa", name: "السبعة وVIP", company: process.env.ERPNEXT_SABAA_COMPANY || "شركة قرارة فرع السبعة VIP",
      url: process.env.ERPNEXT_SABAA_URL || "https://al-sabaa.garrara.ly",
      key: process.env.ERPNEXT_SABAA_API_KEY, secret: process.env.ERPNEXT_SABAA_API_SECRET },
    { id: "ain_zara", name: "عين زارة", company: process.env.ERPNEXT_AIN_ZARA_COMPANY || "",
      url: process.env.ERPNEXT_AIN_ZARA_URL || "https://ain-zara.garrara.ly",
      key: process.env.ERPNEXT_AIN_ZARA_API_KEY, secret: process.env.ERPNEXT_AIN_ZARA_API_SECRET },
    { id: "wadi_al_rabee", name: "وادي الربيع", company: process.env.ERPNEXT_WADI_COMPANY || "شركة قرارة فرع وادي الربيع",
      url: process.env.ERPNEXT_WADI_URL || "https://wadi-al-rabie.garrara.ly",
      key: process.env.ERPNEXT_WADI_API_KEY, secret: process.env.ERPNEXT_WADI_API_SECRET },
  ].map(item => ({ ...item, source: "environment" as const, updatedAt: null }));
}

function mergeConnections(records: StoredErpConnection[]) {
  const saved = new Map(records.map(record => [record.branch_id, record]));
  return environmentConnections().map(item => {
    const record = saved.get(item.id);
    return record ? { ...item, url: record.server_url, company: record.company,
      key: decryptErpCredential(record.encrypted_api_key, item.id),
      secret: decryptErpCredential(record.encrypted_api_secret, item.id),
      source: "saved" as const, updatedAt: record.updated_at } : item;
  });
}

const factories = [
  { id: "misrata_cut", name: "مصنع القص · مصراتة", company: "مصنع قرارة مصراته" },
  { id: "misrata_cut_new", name: "مصنع القص الجديد · مصراتة", company: "مصنع قرارة مصراتة الجديد" },
];

export function isSalesBranch(id: string) {
  return factories.some(item => item.id === id) || environmentConnections().some(item => item.id === id);
}

// ERP installations differ in the final letter of Misrata. Only accept exact Company
// IDs, never customer names or substring matches. Share one lookup across parallel reports.
let directory: { server: string; expires: number; names: Promise<string[]> } | undefined;
function companyNames(main: ErpConnection): Promise<string[]> {
  if (!main.url || !main.key || !main.secret) return Promise.resolve([]);
  const server = JSON.stringify([main.url, main.updatedAt]);
  if (directory?.server === server && directory.expires > Date.now()) return directory.names;
  const names = (async () => {
    const url = new URL("/api/resource/Company", main.url);
    if (url.protocol !== "https:" || url.username || url.password) return [];
    url.searchParams.set("fields", '["name"]');
    url.searchParams.set("filters", JSON.stringify([["name", "like", "مصنع قرارة مصرات%"]]));
    const response = await fetch(url, { headers: { Authorization: `token ${main.key}:${main.secret}` },
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(4000) });
    if (!response.ok) throw new Error("Factory directory unavailable");
    const { data } = await response.json();
    return data.map((row: { name: string }) => row.name).filter((name: unknown) => typeof name === "string");
  })().catch(() => {
    // Keep parallel lookups coalesced, but don't mask recovery for five minutes
    // when DNS or ERP was unavailable while resolving factory name variants.
    if (directory?.names === names) directory.expires = Date.now() + 5000;
    return [];
  });
  directory = { server, expires: Date.now() + 300000, names };
  return names;
}

async function withFactories(base: ErpConnection[]) {
  // Derive credentials after decryption so saved settings and key rotations apply immediately.
  const main = base.find(item => item.id === "gr" && item.source === "saved")
    ?? base.find(item => item.id === "holding")!;
  const names = await companyNames(main);
  return [...base, ...factories.map(factory => {
    const variant = factory.company.includes("مصراته")
      ? factory.company.replace("مصراته", "مصراتة") : factory.company.replace("مصراتة", "مصراته");
    const company = !names.includes(factory.company) && names.includes(variant) ? variant : factory.company;
    return { ...main, ...factory, company };
  })];
}

export async function branchConnections() {
  if (process.env.SUPABASE_SECRET_KEY) {
    try { return withFactories(mergeConnections(await readStoredErpConnections())); }
    catch (error) {
      console.error("ERPNext saved connection lookup failed:", error instanceof Error ? error.message : "unknown error");
    }
  }
  return withFactories(environmentConnections());
}

export async function fetchBranchCompanyCurrency(branch: string, reader?: import("./manager-debt-read").DebtReader): Promise<string | null> {
  const config = (await branchConnections()).find(item => item.id === branch);
  if (!config?.url || !config.company || !config.key || !config.secret) return null;
  try {
    const base = new URL(config.url);
    if (base.protocol !== "https:" || base.username || base.password) return null;
    const url = new URL(`/api/resource/Company/${encodeURIComponent(config.company)}`, base);
    url.searchParams.set("fields", JSON.stringify(["default_currency"]));
    const response = await (reader ?? fetch)(url, { headers: { Authorization: `token ${config.key}:${config.secret}` },
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12000) });
    if (!response.ok) return null;
    const body = await response.json();
    const currency = String(body.data?.default_currency || "").trim();
    return /^[A-Za-z]{3}$/.test(currency) ? currency.toUpperCase() : null;
  } catch { return null; }
}

function publicConnections(connections: ErpConnection[]) {
  return connections.map(({ id, name, company, url, key, secret, source, updatedAt }) => ({
    id, name, company, url, configured: Boolean(url && company && key && secret), source, updatedAt,
  }));
}

export async function salesConnections() {
  return publicConnections(await branchConnections());
}

export async function saveBranchConnection(input: { branch: string; url: string; company: string;
  apiKey?: string; apiSecret?: string }) {
  const records = await readStoredErpConnections();
  const current = mergeConnections(records);
  const selected = current.find(item => item.id === input.branch);
  if (!selected) throw new Error("الفرع غير متاح.");
  let url: URL;
  try { url = new URL(input.url.trim()); }
  catch { throw new Error("عنوان سيرفر ERPNext غير صحيح."); }
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      !(url.hostname === "garrara.ly" || url.hostname.endsWith(".garrara.ly")))
    throw new Error("استخدم رابط HTTPS من نطاق garrara.ly لهذا الفرع.");
  const company = input.company.trim();
  if (!company || company.length > 180) throw new Error("أدخل اسم الشركة كما هو مسجل في ERPNext.");
  const key = input.apiKey?.trim() || selected.key || "";
  const secret = input.apiSecret?.trim() || selected.secret || "";
  if (!/^[A-Za-z0-9_-]{8,256}$/.test(key) || !/^[A-Za-z0-9_-]{8,256}$/.test(secret))
    throw new Error("أدخل مفتاح API وكلمة مرور API الصحيحين، بدون مسافات.");
  const target = input.branch === "holding" || input.branch === "gr" ? ["holding", "gr"] : [input.branch];
  await writeStoredErpConnections(target.map(branch => ({
    branch, url: url.origin, key, secret,
    company: branch === input.branch ? company : current.find(item => item.id === branch)!.company,
  })));
  return publicConnections(await withFactories(mergeConnections(await readStoredErpConnections())));
}

export async function fetchSalesReport(filters: SalesFilters, options: { skipQuantities?: boolean } = {}): Promise<SalesReport> {
  validateSalesFilters(filters);
  const config = (await branchConnections()).find(branch => branch.id === (filters.branch || "enbaak"));
  if (!config?.key || !config.secret || !config.company || !config.url) throw new Error("يلزم إعداد ربط ERPNext لهذا الفرع من شاشة مزامنة الفروع.");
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
    } else if (!options.skipQuantities) {
      const quantities = await fetchSalesReport({ ...filters, measure: "Quantity" });
      const byCode = new Map(quantities.rows.map(row => [String(row.entity), row.total]));
      for (const row of rows) row.sales_quantity = byCode.get(String(row.entity)) ?? null;
    }
  }
  return { company: config.company, branchName: config.name, columns, rows, fetchedAt: new Date().toISOString(),
    responseMs: Date.now() - started, filters };
}

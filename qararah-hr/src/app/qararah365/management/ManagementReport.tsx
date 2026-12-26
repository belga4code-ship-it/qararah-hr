"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { SalesReport } from "@/lib/erpnext-sales";
import type { DebtReport } from "@/lib/erpnext-debts";
import type { PayablesReport } from "@/lib/erpnext-payables";
import type { StockResult } from "@/lib/erpnext-stock";
import type { ProfitReport } from "@/lib/qararah-profit-report";
import { tripoliDate } from "@/lib/qararah-exchange";
import { Freshness, ReportBrief, reportNumber, reportTime, type CacheInfo } from "../ReportPresentation";
import type { ManagementPdfPayload, ManagementPdfSection, ManagementPdfTable } from "@/lib/management-pdf-types";
import type { InventoryAnalysis } from "@/lib/inventory-analysis";
import "./management.css";

type Cached<T> = T & { _cache?: CacheInfo };
type Section<T> = { data: Cached<T> | null; error: string };
type InvoiceSummary = { count: number; fetchedAt: string; rows: {
  name: string; posting_date: string; customer: string; grand_total: number; currency: string;
}[] };
type Reconciliation = { status: "match" | "difference" | "unavailable"; checkedAt: string; checks: {
  label: string; status: "match" | "difference" | "unavailable"; shown: number | null; erp: number | null; detail?: string;
}[] };

export default function ManagementReport({ branches, canManage }: { canManage: boolean; branches: { id: string; name: string; configured: boolean }[] }) {
  const [branch, setBranch] = useState(branches[0].id);
  const [from, setFrom] = useState(() => tripoliDate().slice(0, 8) + "01");
  const [to, setTo] = useState(tripoliDate);
  const [snapshot, setSnapshot] = useState<{ branch: string; from: string; to: string; at: string } | null>(null);
  const [sales, setSales] = useState<Section<SalesReport>>({ data: null, error: "" });
  const [items, setItems] = useState<Section<SalesReport>>({ data: null, error: "" });
  const [stock, setStock] = useState<Section<StockResult>>({ data: null, error: "" });
  const [debts, setDebts] = useState<Section<DebtReport>>({ data: null, error: "" });
  const [payables, setPayables] = useState<Section<PayablesReport>>({ data: null, error: "" });
  const [profit, setProfit] = useState<Section<ProfitReport>>({ data: null, error: "" });
  const [financial, setFinancial] = useState<Section<{ fetchedAt: string; summary: { label: string; value: number; currency: string }[]; rows: { account: string; currency: string; indent: number; total: number | null }[] }>>({ data: null, error: "" });
  const [invoices, setInvoices] = useState<Section<InvoiceSummary>>({ data: null, error: "" });
  const [busy, setBusy] = useState(false);
  const [retryingProfit, setRetryingProfit] = useState(false);
  const [stage, setStage] = useState("");
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [showAllReceivables, setShowAllReceivables] = useState(false);
  const [cacheMessage, setCacheMessage] = useState("");
  const [exporting, setExporting] = useState<"summary" | "full" | null>(null);
  const [pdfError, setPdfError] = useState("");
  const [reconciliation, setReconciliation] = useState<Reconciliation | null>(null);
  const [inventory, setInventory] = useState<{ report: InventoryAnalysis; status: string; createdAt: string } | null>(null);
  const [inventoryMessage, setInventoryMessage] = useState("");
  const invalidPeriod = from > to || (Date.parse(to) - Date.parse(from)) / 86400000 > 366;
  const loadReport = useCallback(async (branch: string, from: string, to: string, refresh: string) => {
    setBusy(true);
    setStage("فحص اتصال الفرع");
    setShowAllReceivables(false);
    setSnapshot({ branch, from, to, at: new Date().toISOString() });
    setSales({ data: null, error: "" }); setStock({ data: null, error: "" }); setDebts({ data: null, error: "" });
    setPayables({ data: null, error: "" });
    setItems({ data: null, error: "" }); setProfit({ data: null, error: "" }); setFinancial({ data: null, error: "" }); setInvoices({ data: null, error: "" });
    setReconciliation(null);
    setInventory(null); setInventoryMessage("");
    let source = "auto";
    if (canManage) {
      try {
        const check = await fetch(`/api/qararah365/sync?check=${encodeURIComponent(branch)}`, {
          cache: "no-store", signal: AbortSignal.timeout(20000),
        });
        if (!check.ok) source = "drive";
      } catch { source = "drive"; }
    }
    async function get<T>(path: string, params: Record<string, string>, set: (s: Section<T>) => void): Promise<Cached<T> | null> {
      try {
        const response = await fetch(path + "?" + new URLSearchParams({ ...params, branch, refresh, source }), { cache: "no-store" });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "تعذر الجلب.");
        set({ data: body, error: "" });
        return body as Cached<T>;
      } catch (e) { set({ data: null, error: e instanceof Error ? e.message : "تعذر الجلب." }); return null; }
    }
    setStage("الفواتير");
    const loadedInvoices = await get("/api/qararah365/invoices", { from, to }, setInvoices);
    setStage("مجموعات المبيعات");
    const loadedSales = await get("/api/qararah365/sales", { from, to, group: "Item Group", measure: "Value" }, setSales);
    setStage("الأصناف");
    await get("/api/qararah365/sales", { from, to, group: "Item", measure: "Value" }, setItems);
    setStage("المخزون");
    await get("/api/qararah365/stock", { from, to, report: "Stock Balance" }, setStock);
    setStage("الذمم المدينة");
    const loadedDebts = await get("/api/qararah365/debts", { date: to }, setDebts);
    setStage("الذمم الدائنة");
    const loadedPayables = await get("/api/qararah365/payables", { date: to }, setPayables);
    setStage("الربح الإجمالي");
    await get("/api/qararah365/profit", { from, to, group: "Item Code" }, setProfit);
    setStage("الأرباح والخسائر");
    await get("/api/qararah365/financial", { from, to }, setFinancial);
    setStage("تحليل الركود المحفوظ");
    try {
      const listing = await fetch("/api/qararah365/inventory-analysis", { cache: "no-store" });
      if (!listing.ok) throw new Error();
      const list = await listing.json() as { rows: { id: string; branch_ids: string[]; period_from: string; period_to: string }[] };
      const matches = list.rows.filter(row => row.period_to === to && row.branch_ids.includes(branch));
      const selected = matches.find(row => row.period_from === from) ?? matches[0];
      if (selected) {
        const response = await fetch(`/api/qararah365/inventory-analysis?id=${encodeURIComponent(selected.id)}`, { cache: "no-store" });
        if (!response.ok) throw new Error();
        const saved = await response.json() as { report: InventoryAnalysis; status: string; created_at: string };
        if (!saved.report.sources.some(source => source.branchId === branch && source.source.asOf === to)) throw new Error();
        setInventory({ report: saved.report, status: saved.status, createdAt: saved.created_at });
      } else setInventoryMessage("لا يوجد تحليل مخزون محفوظ لهذا الفرع بتاريخ نهاية التقرير. استخرج التحليل من صفحة المخزون أولاً.");
    } catch { setInventoryMessage("تعذر قراءة تحليل المخزون المحفوظ أو لم يطابق تاريخ التقرير."); }
    setStage("مطابقة الأرقام مع ERPNext");
    if (source === "drive") {
      setReconciliation({ status: "unavailable", checkedAt: new Date().toISOString(), checks: [] });
    } else try {
      const receivables: Record<string, number> = {};
      for (const row of loadedDebts?.rows || []) receivables[row.currency] = (receivables[row.currency] || 0) + row.balance;
      const payables: Record<string, number> = {};
      for (const row of loadedPayables?.rows || []) if (row.balance > 0)
        payables[row.currency] = (payables[row.currency] || 0) + row.balance;
      const response = await fetch("/api/qararah365/management/reconcile", {
        method: "POST", headers: { "content-type": "application/json" }, cache: "no-store",
        body: JSON.stringify({ branch, from, to,
          sales: loadedSales ? loadedSales.rows.filter(row => !Number(row.indent) && row.entity)
            .reduce((sum, row) => sum + (Number(row.total) || 0), 0) : null,
          invoices: loadedInvoices?.count ?? null, receivables: loadedDebts ? receivables : null,
          payables: loadedPayables ? payables : null }),
      });
      if (!response.ok) throw new Error();
      setReconciliation(await response.json() as Reconciliation);
    } catch { setReconciliation({ status: "unavailable", checkedAt: new Date().toISOString(), checks: [] }); }
    setStage("");
    setBusy(false);
  }, []);
  async function run(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (invalidPeriod) return;
    await loadReport(branch, from, to, String(new FormData(event.currentTarget).get("refresh") || "0"));
  }
  useEffect(() => {
    if (!autoRefresh || !snapshot) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadReport(snapshot.branch, snapshot.from, snapshot.to, "0");
    }, 15 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, snapshot, loadReport]);
  async function clearCache() {
    if (!window.confirm("مسح النسخ المؤقتة؟ يمكن جلبها مجدداً من ERPNext.")) return;
    try {
      const response = await fetch("/api/qararah365/cache", { method: "DELETE", headers: { "X-Qararah-Action": "clear-cache" } });
      if (!response.ok) throw new Error();
      setCacheMessage("تم مسح النسخ المؤقتة. جلب التقرير التالي سيعيد بناءها.");
    } catch { setCacheMessage("تعذر مسح النسخ المؤقتة."); }
  }
  async function retryProfit() {
    if (!snapshot || busy || retryingProfit) return;
    setRetryingProfit(true);
    setProfit({ data: null, error: "" });
    try {
      const response = await fetch("/api/qararah365/profit?" + new URLSearchParams({
        branch: snapshot.branch, from: snapshot.from, to: snapshot.to, group: "Item Code", refresh: "1",
      }), { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "تعذر جلب الربحية.");
      setProfit({ data: body, error: "" });
    } catch (error) {
      setProfit({ data: null, error: error instanceof Error ? error.message : "تعذر جلب الربحية." });
    } finally { setRetryingProfit(false); }
  }
  const salesTotal = sales.data?.rows.filter(r => !Number(r.indent) && r.entity).reduce((s, r) => s + (Number(r.total) || 0), 0);
  const topSales = sales.data?.rows.filter(r => !Number(r.indent) && r.entity)
    .sort((a, b) => (Number(b.total) || 0) - (Number(a.total) || 0))[0];
  const itemRows = (items.data?.rows ?? []).filter(r => !Number(r.indent) && r.entity)
    .sort((a, b) => (Number(b.total) || 0) - (Number(a.total) || 0));
  const invoiceRows = invoices.data?.rows ?? [];
  const stockRows = stock.data?.rows ?? [];
  const receivableRows = [...(debts.data?.rows ?? [])].sort((a, b) => b.balance - a.balance);
  const payableRows = (payables.data?.rows ?? []).filter(row => row.balance > 0)
    .sort((a, b) => b.balance - a.balance);
  const supplierAdvances = (payables.data?.rows ?? []).filter(row => row.balance < 0);
  const customerCredits = debts.data?.customerCredits ?? [];
  const inventoryItems = inventory?.report.items.filter(item => item.branchId === snapshot?.branch) ?? [];
  const eligibleInventoryValue = inventoryItems.filter(item => item.valueIncluded).reduce((sum, item) => sum + item.value, 0);
  const dormantInventoryValue = inventoryItems.filter(item => item.valueIncluded && ["stagnant", "severe"].includes(item.status))
    .reduce((sum, item) => sum + item.value, 0);
  const inventorySource = inventory?.report.sources.find(source => source.branchId === snapshot?.branch);
  const inventoryNote = inventory && inventorySource ? `تحليل المخزون المحفوظ ${inventory.report.options.from} إلى ${inventory.report.options.to} · ${inventory.status === "approved" ? "معتمد" : "مسودة"}${inventory.report.summary.partial ? " · جزئي ويحتاج مراجعة" : ""} · مصدر ${inventorySource.source.kind === "live" ? "ERPNext" : inventorySource.source.kind === "drive" ? "Google Drive" : "Excel"} · جلب ${reportTime(inventorySource.source.fetchedAt)}.` : "";
  const debtCurrencies = new Map<string, number>();
  for (const row of debts.data?.rows ?? []) debtCurrencies.set(row.currency || "عملة غير محددة", (debtCurrencies.get(row.currency || "عملة غير محددة") || 0) + row.balance);
  const payableCurrencies = new Map<string, number>();
  for (const row of payableRows) payableCurrencies.set(row.currency, (payableCurrencies.get(row.currency) || 0) + row.balance);
  const customerCreditCurrencies = new Map<string, number>();
  for (const row of customerCredits) customerCreditCurrencies.set(row.currency, (customerCreditCurrencies.get(row.currency) || 0) + row.balance);
  const supplierAdvanceCurrencies = new Map<string, number>();
  for (const row of supplierAdvances) supplierAdvanceCurrencies.set(row.currency, (supplierAdvanceCurrencies.get(row.currency) || 0) - row.balance);
  const points = [
    ...(reconciliation?.status === "difference" ? ["تنبيه: ظهرت فروقات بين التقرير وERPNext؛ راجع المطابقة قبل الاعتماد."] : []),
    ...(reconciliation?.status === "unavailable" ? ["تعذرت مطابقة الأرقام مباشرة مع ERPNext؛ التقرير غير معتمد حتى يكتمل الفحص."] : []),
    ...(inventory ? [inventoryNote, `قيمة الراكد المؤكد ${reportNumber(dormantInventoryValue)} من المخزون المؤهل ${reportNumber(eligibleInventoryValue)} بعملة الشركة؛ لا تشمل بطيء الحركة.`] : []),
    ...(financial.data ? ["الأرباح والخسائر من تقرير ERPNext الرسمي؛ مطابقة التقرير أعلاه لا تشمل هذا القسم."] : ["الأرباح والخسائر: لم تتوفر البيانات المباشرة من ERPNext."]),
    ...(sales.data && salesTotal !== undefined ? ["مبيعات الفترة " + reportNumber(salesTotal) + " بعملة الشركة."] : []),
    ...(items.data ? ["عدد الأصناف الظاهرة في تحليل المبيعات " + reportNumber(itemRows.length) + "."] : []),
    ...(invoices.data ? ["عدد فواتير البيع المعتمدة " + reportNumber(invoices.data.count) + "."] : []),
    ...(topSales ? ["أعلى مجموعة مبيعات معروضة " + topSales.entity + " بقيمة " + reportNumber(Number(topSales.total) || 0) + "."] : []),
    ...(stock.data ? ["صفوف المخزون ذات الرصيد السالب " + reportNumber(stockRows.filter(r => Number(r.bal_qty) < 0).length) + "."] : []),
    ...[...debtCurrencies].map(([currency, amount]) => "الذمم المدينة على العملاء حتى " + to + ": " + reportNumber(amount) + " " + currency + "."),
    ...[...payableCurrencies].map(([currency, amount]) => "الذمم الدائنة للموردين حتى " + to + ": " + reportNumber(amount) + " " + currency + "."),
    ...(debts.data ? ["عدد العملاء أصحاب الذمم المدينة " + reportNumber(debts.data.rows.length) + "."] : []),
    ...(payables.data ? ["عدد الموردين أصحاب الذمم الدائنة " + reportNumber(payableRows.length) + "."] : []),
    ...[...customerCreditCurrencies].map(([currency, amount]) => "أرصدة لصالح العملاء، مفصولة عن الذمم المدينة والدائنة للموردين: " + reportNumber(amount) + " " + currency + "."),
    ...[...supplierAdvanceCurrencies].map(([currency, amount]) => "دفعات مقدمة للموردين، مفصولة عن الذمم الدائنة والمدينة على العملاء: " + reportNumber(amount) + " " + currency + "."),
    ...(debts.data?.agingAvailable ? ["عملاء لديهم استحقاق متأخر 30 يوماً فأكثر " +
      reportNumber(debts.data.rows.filter(r => r.aging.some(a => a.days >= 30 && a.amount > 0)).length) + "."] : []),
    ...(profit.data ? ["صفوف الربحية ذات الربح الإجمالي السالب " +
      reportNumber(profit.data.rows.filter(r => r.gross_profit != null && Number(r.gross_profit) < 0).length) + "."] : []),
    ...([["المبيعات", sales.data?._cache], ["الأصناف", items.data?._cache], ["الفواتير", invoices.data?._cache], ["المخزون", stock.data?._cache], ["الذمم المدينة", debts.data?._cache], ["الذمم الدائنة", payables.data?._cache], ["الربحية", profit.data?._cache]] as const)
      .filter(([, cache]) => cache?.stale).map(([name]) => "بيانات " + name + " نسخة قديمة لتعذر التحديث."),
    ...(sales.error || items.error || invoices.error || stock.error || debts.error || payables.error || profit.error ? ["بعض المصادر تعذر جلبها. راجع حالة كل قسم قبل اتخاذ القرار."] : []),
  ];
  const sectionRows: { key: string; label: string; data: { fetchedAt?: string; _cache?: CacheInfo } | null; error: string }[] = [
    { key: "invoices", label: "فواتير البيع", ...invoices },
    { key: "sales", label: "مجموعات المبيعات", ...sales },
    { key: "items", label: "الأصناف", ...items },
    { key: "stock", label: "المخزون", ...stock },
    { key: "debts", label: "الذمم المدينة", ...debts },
    { key: "payables", label: "الذمم الدائنة", ...payables },
    { key: "profit", label: "الربحية", ...profit },
  ];
  const pdfSections: ManagementPdfSection[] = sectionRows.map(section => ({
    key: section.key, label: section.label,
    status: section.data ? "ready" : section.error ? "failed" : "waiting",
    source: !section.data ? null : section.data._cache?.source === "drive" ? "drive" : section.data._cache?.stale ? "stale" :
      section.data._cache?.source === "cache" ? "cache" : "live",
    updatedAt: section.data?._cache?.savedAt || section.data?.fetchedAt || null,
    coverage: section.data?._cache?.coverage || null,
    error: section.error || null,
  }));
  const readyCount = pdfSections.filter(section => section.status === "ready").length;
  const failedCount = pdfSections.filter(section => section.status === "failed").length;
  const staleCount = pdfSections.filter(section => section.source === "stale").length;
  const driveCount = pdfSections.filter(section => section.source === "drive").length;
  const sourceKinds = new Set(pdfSections.filter(section => section.status === "ready").map(section => section.source));
  const sourceLabel = sourceKinds.size > 1 ? "مصادر مختلطة" : sourceKinds.has("drive") ? "نسخة Google Drive" : sourceKinds.has("stale") ? "نسخة مؤقتة قديمة" :
    sourceKinds.has("cache") ? "نسخة مؤقتة حديثة" : sourceKinds.has("live") ? "ERPNext مباشر" : "بانتظار البيانات";
  async function downloadPdf(mode: "summary" | "full") {
    if (!snapshot || busy || exporting || readyCount === 0) return;
    setPdfError(""); setExporting(mode);
    const branchName = branches.find(item => item.id === snapshot.branch)?.name || snapshot.branch;
    const rawTables = mode === "summary" ? [] : [
      ...(sales.data ? [{ title: "المبيعات حسب مجموعة الصنف", headers: ["المجموعة", "القيمة"],
        rows: sales.data.rows.filter(row => !Number(row.indent) && row.entity)
          .map(row => [row.entity_name || row.entity, reportNumber(Number(row.total) || 0)]) }] : []),
      ...(items.data ? [{ title: "المبيعات حسب الصنف", headers: ["الصنف", "الكود", "القيمة", "الكمية"],
        rows: itemRows.map(row => [row.entity_name || "اسم غير متاح", row.entity,
          reportNumber(Number(row.total) || 0), row.sales_quantity == null ? "—" : reportNumber(Number(row.sales_quantity) || 0)]) }] : []),
      ...(invoices.data ? [{ title: "أحدث فواتير البيع المتاحة", headers: ["الفاتورة", "التاريخ", "العميل", "المبلغ", "العملة"],
        rows: invoiceRows.map(row => [row.name, row.posting_date, row.customer,
          reportNumber(Number(row.grand_total) || 0), row.currency]) }] : []),
      ...(debts.data ? [{ title: "الذمم المدينة على العملاء", headers: ["العميل", "مجموعة العميل", "المستحق", "العملة"],
        rows: receivableRows.map(row => [row.name, row.group, reportNumber(row.balance), row.currency]) }] : []),
      ...(payables.data ? [{ title: "الذمم الدائنة للموردين", headers: ["المورد", "الكود", "المستحق", "العملة"],
        rows: payableRows.map(row => [row.name, row.supplier, reportNumber(row.balance), row.currency]) }] : []),
      ...(profit.data ? [{ title: "الربح الإجمالي حسب الصنف", headers: ["الصنف", "الكود", "الربح الإجمالي", "العملة"],
        rows: profit.data.rows.map(row => [String(row.item_name || "اسم غير متاح"), String(row.item_code || "—"),
          row.gross_profit == null ? "—" : reportNumber(Number(row.gross_profit)), String(row.currency || "غير محددة")]) }] : []),
      ...(financial.data ? [{ title: "الأرباح والخسائر حسب حسابات ERPNext", headers: ["الحساب أو الإجمالي", "قيمة الفترة", "العملة"],
        rows: financial.data.rows.map(row => [row.account || "—", row.total === null ? "—" : reportNumber(row.total), row.currency || "غير محددة"]) }] : []),
    ];
    const tables: ManagementPdfTable[] = rawTables.map(table => ({ ...table,
      rows: table.rows.map(row => row.map(cell => cell == null ? "" : String(cell))),
    }));
    const payload: ManagementPdfPayload = {
      mode, branch: branchName, from: snapshot.from, to: snapshot.to, generatedAt: new Date().toISOString(),
      reconciliation: { status: reconciliation?.status || "unavailable", checkedAt: reconciliation?.checkedAt || null },
      sections: pdfSections,
      kpis: [
        ...(sales.data ? [{ label: "مبيعات الفترة", value: reportNumber(salesTotal || 0), unit: "بعملة الشركة" }] : []),
        ...(invoices.data ? [{ label: "فواتير البيع المعتمدة", value: reportNumber(invoices.data.count), unit: "فاتورة" }] : []),
        ...(inventory ? [{ label: "الراكد المؤكد · تحليل محفوظ", value: reportNumber(dormantInventoryValue), unit: "عملة الشركة · حسب فترة التحليل" }] : []),
        ...(financial.data?.summary ?? []).map(row => ({ label: row.label + " · ERPNext", value: reportNumber(row.value), unit: row.currency || "عملة غير محددة" })),
        ...[...debtCurrencies].map(([currency, amount]) => ({ label: "الذمم المدينة · العملاء", value: reportNumber(amount), unit: currency })),
        ...[...payableCurrencies].map(([currency, amount]) => ({ label: "الذمم الدائنة · الموردون", value: reportNumber(amount), unit: currency })),
        ...[...customerCreditCurrencies].map(([currency, amount]) => ({ label: "أرصدة لصالح العملاء", value: reportNumber(amount), unit: currency })),
        ...[...supplierAdvanceCurrencies].map(([currency, amount]) => ({ label: "دفعات مقدمة للموردين", value: reportNumber(amount), unit: currency })),
      ], points, tables,
    };
    try {
      const response = await fetch("/api/qararah365/management/pdf", {
        method: "POST", headers: { "content-type": "application/json", "x-qararah-action": "management-pdf" },
        body: JSON.stringify(payload), cache: "no-store",
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error || "تعذر تنزيل PDF.");
      }
      const blob = await response.blob();
      if (blob.type !== "application/pdf" || blob.size < 1000) throw new Error("ملف PDF غير صالح. أعد المحاولة.");
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url; link.download = `qararah-manager-${snapshot.from}-${snapshot.to}-${mode}.pdf`;
      document.body.appendChild(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (error) { setPdfError(error instanceof Error ? error.message : "تعذر تنزيل PDF."); }
    finally { setExporting(null); }
  }
  return <main className="bi-page page-content management-report" dir="rtl">
    <header><p className="bi-eyebrow">قرارة 365 — ذكاء الأعمال</p><h1>تقرير المدير</h1></header>
    <form className="bi-filters" onSubmit={run}>
      <label>الفرع<select value={branch} disabled={busy} onChange={e => setBranch(e.target.value)}>
        {branches.map(b => <option key={b.id} value={b.id} disabled={!b.configured}>{b.name}</option>)}</select></label>
      <label>من تاريخ<input type="date" required value={from} disabled={busy} onChange={e => setFrom(e.target.value)} /></label>
      <label>إلى تاريخ<input type="date" required value={to} disabled={busy} onChange={e => setTo(e.target.value)} /></label>
      <label><span><input type="checkbox" name="refresh" value="1" /> تحديث مباشر من ERPNext</span></label>
      <label><span><input type="checkbox" checked={autoRefresh} onChange={e => setAutoRefresh(e.target.checked)} /> تحديث كل 15 دقيقة أثناء فتح الشاشة</span></label>
      <button disabled={busy || invalidPeriod || !branches.find(b => b.id === branch)?.configured}>{busy ? "جارٍ إعداد التقرير…" : "إعداد تقرير المدير"}</button>
      {canManage && <button type="button" onClick={() => void clearCache()} disabled={busy}>مسح النسخ المؤقتة</button>}
    </form>
    {busy && <p className="report-freshness" role="status">جارٍ {stage || "إعداد التقرير"}… تظهر الأقسام تدريجياً، ويُستخدم Google Drive عند انقطاع ERPNext.</p>}
    {invalidPeriod && <p className="bi-error">اختر فترة مرتبة لا تتجاوز سنة.</p>}
    {cacheMessage && <p role="status">{cacheMessage}</p>}
    {snapshot && <>
      <section className="management-source-status" aria-label="مطابقة الأرقام">
        <h2>مطابقة الأرقام مع ERPNext</h2>
        <p>{busy ? "جارٍ التحقق" : reconciliation?.status === "match" ? "إجمالي المبيعات وعدد الفواتير والذمم المدينة والدائنة مطابقون للبيانات المباشرة." :
          reconciliation?.status === "difference" ? "توجد فروقات؛ راجعها قبل اعتماد تقرير المدير." :
          "لم تكتمل المطابقة المباشرة. لا تعتمد التقرير حتى يعود الاتصال ويُعاد الفحص."}</p>
        {reconciliation?.checkedAt && <small>آخر فحص: {reportTime(reconciliation.checkedAt)}</small>}
        {!!reconciliation?.checks.length && <div className="management-source-grid">{reconciliation.checks.map((check, index) =>
          <div className={`management-source-card ${check.status === "match" ? "" : "failed"}`} key={`${check.label}-${index}`}>
            <strong>{check.label}</strong><span>{check.status === "match" ? "مطابق" : check.status === "difference" ? "فرق" : "تعذر التحقق"}</span>
            {check.shown !== null && <small>HR: {reportNumber(check.shown)}</small>}
            {check.erp !== null && <small>ERPNext: {reportNumber(check.erp)}</small>}
            {check.detail && <small>{check.detail}</small>}
          </div>)}</div>}
      </section>
      <section className="management-source-status" aria-label="حالة بيانات التقرير">
        <div className="management-source-heading"><div><h2>حالة بيانات التقرير</h2>
          <p>{busy ? "جارٍ جمع الأقسام واحداً بعد الآخر" : readyCount === 7 ?
            staleCount || driveCount ? `كل الأقسام متاحة، منها ${staleCount} مؤقتة قديمة و${driveCount} من Google Drive` : "اكتملت جميع الأقسام" :
            `التقرير جزئي: ${readyCount} من 7 أقسام متاحة${failedCount ? `، وتعذر ${failedCount}` : ""}`}
            {" · "}المصدر: {sourceLabel}</p></div><strong>{readyCount} / 7</strong></div>
        <div className="management-source-grid">{pdfSections.map(section => {
          const state = section.status === "failed" ? "تعذر الجلب" : section.status === "waiting" ?
            busy ? "بانتظار الجلب" : "لا توجد بيانات" : section.source === "drive" ? "نسخة Google Drive" : section.source === "stale" ?
            "نسخة مؤقتة قديمة" : section.source === "cache" ? "نسخة مؤقتة حديثة" : "ERPNext مباشر";
          return <div key={section.key} className={`management-source-card ${section.status === "failed" ? "failed" : section.source === "stale" ? "stale" : ""}`}>
            <strong>{section.label}</strong><span>{state}</span>
            {section.updatedAt && <small>تحديث: {reportTime(section.updatedAt)}</small>}
            {section.coverage && <small>الفترة: {section.coverage.from} إلى {section.coverage.to}</small>}
            {section.error && <small>{section.error}</small>}
          </div>;
        })}</div>
        {readyCount < 7 && !busy && <p className="management-partial-note">النتائج الظاهرة تخص الأقسام المتاحة فقط. راجع الأقسام الناقصة قبل اعتماد التقرير.</p>}
      </section>
      <section className="management-source-status" aria-label="تحليل المخزون المحفوظ">
        <h2>الركود من تحليل المخزون</h2>
        {inventory ? <><p>{inventoryNote}</p>
          <p>قيمة الراكد المؤكد: <strong>{reportNumber(dormantInventoryValue)}</strong> · نسبة الراكد من القيمة المؤهلة: <strong>{eligibleInventoryValue > 0 ? reportNumber(dormantInventoryValue / eligibleInventoryValue * 100) + "%" : "غير متاحة"}</strong>.</p>
          <p>المؤشر حسب تعريف التحليل الحالي ولا يشمل بطيء الحركة. فترة التحليل قد تختلف عن فترة تقرير المدير.</p></> : <p>{inventoryMessage || "جارٍ البحث عن تحليل محفوظ…"}</p>}
        <a href="/qararah365/inventory-analysis">فتح تحليل المخزون والتوصيات</a>
      </section>
      <ReportBrief title="تقرير المدير" source={(branches.find(b => b.id === snapshot.branch)?.name || snapshot.branch) + " · " + sourceLabel + " · " + snapshot.from + " إلى " + snapshot.to}
        date={snapshot.at} points={points} />
      <div className="management-kpis" aria-label="مؤشرات التقرير">
        {sales.data && <article><span>مبيعات الفترة</span><strong>{reportNumber(salesTotal || 0)}</strong><small>بعملة الشركة</small></article>}
        {invoices.data && <article><span>فواتير البيع المعتمدة</span><strong>{reportNumber(invoices.data.count)}</strong><small>{snapshot.from} إلى {snapshot.to}</small></article>}
        {debts.data && [...debtCurrencies].map(([currency, amount]) =>
          <article key={`receivable-${currency}`} className="management-kpi-receivable"><span>الذمم المدينة · العملاء</span>
            <strong>{reportNumber(amount)}</strong><small>{currency} · حتى {snapshot.to}</small></article>)}
        {payables.data && [...payableCurrencies].map(([currency, amount]) =>
          <article key={`payable-${currency}`} className="management-kpi-payable"><span>الذمم الدائنة · الموردون</span>
            <strong>{reportNumber(amount)}</strong><small>{currency} · حتى {snapshot.to}</small></article>)}
        {[...customerCreditCurrencies].map(([currency, amount]) =>
          <article key={`customer-credit-${currency}`} className="management-kpi-offset"><span>أرصدة لصالح العملاء</span>
            <strong>{reportNumber(amount)}</strong><small>{currency} · خارج الذمم المدينة</small></article>)}
        {[...supplierAdvanceCurrencies].map(([currency, amount]) =>
          <article key={`supplier-advance-${currency}`} className="management-kpi-offset"><span>دفعات مقدمة للموردين</span>
            <strong>{reportNumber(amount)}</strong><small>{currency} · خارج الذمم الدائنة</small></article>)}
      </div>
      <div className="bi-tools report-actions management-pdf-actions">
        <button type="button" disabled={busy || exporting !== null || readyCount === 0} onClick={() => void downloadPdf("summary")}>
          {exporting === "summary" ? "جارٍ إعداد PDF…" : "تنزيل PDF الملخص"}</button>
        <button type="button" disabled={busy || exporting !== null || readyCount === 0} onClick={() => void downloadPdf("full")}>
          {exporting === "full" ? "جارٍ إعداد PDF…" : readyCount === 7 ? "تنزيل PDF التقرير الكامل" : "تنزيل PDF الأقسام المتاحة"}</button>
        <small>الملف يُنشأ من البيانات الظاهرة أعلاه؛ إذا تعذر قسم سيظهر نقصه داخل PDF.</small>
      </div>
      {pdfError && <p className="bi-error" role="alert">{pdfError}</p>}
      <div className="report-detail">
        <h2>الأرباح والخسائر</h2>
        {financial.error && <p className="bi-error">{financial.error}</p>}
        {financial.data && <><p>تقرير ERPNext الرسمي للفترة، بأرقامه وتصنيف حساباته. السطور المجمعة والتفصيلية متداخلة ولا تُجمع معاً. مطابقة تقرير المدير لا تشمل هذا القسم.</p>
          <small>وقت الجلب: {reportTime(financial.data.fetchedAt)}</small>
          <div className="management-kpis">{financial.data.summary.map((row, index) => <article key={index}><span>{row.label}</span>
            <strong>{reportNumber(row.value)}</strong><small>{row.currency || "عملة غير محددة"} · ERPNext</small></article>)}</div>
          <div className="bi-table report-responsive"><table><thead><tr><th>الحساب أو الإجمالي</th><th>قيمة الفترة</th><th>العملة</th></tr></thead>
            <tbody>{financial.data.rows.map((row, index) => <tr key={index}><td data-label="الحساب أو الإجمالي">{row.indent > 0 ? "↳ " : ""}{row.account || "—"}</td>
              <td data-label="قيمة الفترة">{row.total === null ? "—" : reportNumber(row.total)}</td><td data-label="العملة">{row.currency || "غير محددة"}</td></tr>)}</tbody></table></div></>}
        <h2>المبيعات</h2>{sales.error && <p className="bi-error">{sales.error}</p>}
        {sales.data && <><Freshness cache={sales.data._cache} fetchedAt={sales.data.fetchedAt} />
          <div className="bi-table report-responsive"><table><thead><tr><th>المجموعة</th><th>القيمة</th></tr></thead>
            <tbody>{sales.data.rows.filter(r => !Number(r.indent) && r.entity).map((r, i) => <tr key={i}>
              <td data-label="المجموعة">{r.entity_name || r.entity}</td><td data-label="القيمة">{reportNumber(Number(r.total) || 0)}</td>
            </tr>)}</tbody></table></div></>}
        <h2>أعلى الأصناف مبيعاً</h2>{items.error && <p className="bi-error">{items.error}</p>}
        {items.data && <><Freshness cache={items.data._cache} fetchedAt={items.data.fetchedAt} />
          <p>عدد الأصناف في التقرير {reportNumber(itemRows.length)}. الجدول يعرض أعلى 20 صنفاً حسب القيمة.</p>
          <div className="bi-table report-responsive"><table><thead><tr><th>الصنف</th><th>القيمة</th><th>الكمية</th></tr></thead>
            <tbody>{itemRows.slice(0, 20).map((r, i) => <tr key={i}>
              <td data-label="الصنف"><span className="management-item"><strong>{r.entity_name || "اسم غير متاح"}</strong><code>{r.entity}</code></span></td>
              <td data-label="القيمة">{reportNumber(Number(r.total) || 0)}</td>
              <td data-label="الكمية">{r.sales_quantity == null ? "—" : reportNumber(Number(r.sales_quantity) || 0)}</td>
            </tr>)}</tbody></table></div></>}
        <h2>الفواتير المباعة</h2>{invoices.error && <p className="bi-error">{invoices.error}</p>}
        {invoices.data && <><Freshness cache={invoices.data._cache} fetchedAt={invoices.data.fetchedAt} />
          <p>عدد فواتير البيع المعتمدة {reportNumber(invoices.data.count)}. الجدول يعرض أحدث 30 فاتورة، والمرتجعات منفصلة عن هذا العدد.</p>
          <div className="bi-table report-responsive"><table><thead><tr><th>الفاتورة</th><th>التاريخ</th><th>العميل</th><th>المبلغ</th><th>العملة</th></tr></thead>
            <tbody>{invoiceRows.map(r => <tr key={r.name}><td data-label="الفاتورة">{r.name}</td><td data-label="التاريخ">{r.posting_date}</td>
              <td data-label="العميل">{r.customer}</td><td data-label="المبلغ">{reportNumber(Number(r.grand_total) || 0)}</td>
              <td data-label="العملة">{r.currency}</td></tr>)}</tbody></table></div></>}
        <h2>المخزون</h2>{stock.error && <p className="bi-error">{stock.error}</p>}
        {stock.data && <><Freshness cache={stock.data._cache} fetchedAt={stock.data.fetchedAt} />
          <p>صفوف الأصناف دون حركة بالفترة المحددة {reportNumber(stockRows.filter(r => Number(r.bal_qty) > 0 && !Number(r.in_qty) && !Number(r.out_qty)).length)}.</p></>}
        <section className="management-debts" aria-labelledby="receivables-title">
          <h2 id="receivables-title">الذمم المدينة <small>على العملاء · حتى {snapshot.to}</small></h2>
          {debts.error && <p className="bi-error">{debts.error}</p>}
          {debts.data && <><Freshness cache={debts.data._cache} fetchedAt={debts.data.fetchedAt} />
            <p>مبالغ مستحقة للشركة على {reportNumber(receivableRows.length)} عميلاً، حسب عملة الحساب. أرصدة العملاء الدائنة منفصلة. الشاشة تعرض أعلى 30 عميلاً، والتقرير الكامل PDF يشمل الجميع.</p>
            {receivableRows.length ? <div className="bi-table report-responsive"><table><thead><tr><th>العميل</th><th>المجموعة</th><th>المبلغ المستحق</th><th>العملة</th></tr></thead>
              <tbody>{receivableRows.map((r, index) => <tr key={r.id} className={!showAllReceivables && index >= 30 ? "management-receivable-extra" : undefined}>
                <td data-label="العميل">{r.name}</td><td data-label="المجموعة">{r.group}</td>
                <td data-label="المبلغ المستحق">{reportNumber(r.balance)}</td><td data-label="العملة">{r.currency}</td>
              </tr>)}</tbody></table></div> : <p className="bi-empty">لا توجد ذمم مدينة ظاهرة في التقرير.</p>}
            {receivableRows.length > 30 && <button className="management-show-all" type="button" onClick={() => setShowAllReceivables(value => !value)}>
              {showAllReceivables ? "عرض أعلى 30 عميلاً" : `عرض جميع العملاء (${reportNumber(receivableRows.length)})`}
            </button>}
            {customerCredits.length > 0 && <p className="management-advance-note">يوجد {reportNumber(customerCredits.length)} عميلاً لهم أرصدة لصالحهم. إجماليها ظاهر منفصلاً في البطاقات ولا يدخل في الذمم المدينة.</p>}
          </>}
        </section>
        <section className="management-debts" aria-labelledby="payables-title">
          <h2 id="payables-title">الذمم الدائنة <small>للموردين · حتى {snapshot.to}</small></h2>
          {payables.error && <p className="bi-error">{payables.error}</p>}
          {payables.data && <><Freshness cache={payables.data._cache} fetchedAt={payables.data.fetchedAt} />
            <p>مبالغ مستحقة على الشركة إلى {reportNumber(payableRows.length)} مورداً، حسب عملة الحساب. دفعات الموردين المقدمة منفصلة ولا تُخصم من الإجمالي.</p>
            {payableRows.length ? <div className="bi-table report-responsive"><table><thead><tr><th>المورد</th><th>الكود</th><th>المبلغ المستحق</th><th>العملة</th></tr></thead>
              <tbody>{payableRows.map(r => <tr key={r.id}>
                <td data-label="المورد">{r.name}</td><td data-label="الكود">{r.supplier}</td>
                <td data-label="المبلغ المستحق">{reportNumber(r.balance)}</td><td data-label="العملة">{r.currency}</td>
              </tr>)}</tbody></table></div> : <p className="bi-empty">لا توجد ذمم دائنة ظاهرة في التقرير.</p>}
            {supplierAdvances.length > 0 && <p className="management-advance-note">أرصدة مقدمة أو دائنة لدى الموردين: {reportNumber(supplierAdvances.length)} موردين.</p>}
          </>}
        </section>
        <h2>الربحية</h2>{profit.error && <div className="bi-error"><p>{profit.error}</p>
          <button type="button" disabled={busy || retryingProfit} onClick={() => void retryProfit()}>
            {retryingProfit ? "جارٍ إعادة المحاولة…" : "إعادة محاولة الربحية فقط"}</button></div>}
        {profit.data && <><Freshness cache={profit.data._cache} fetchedAt={profit.data.fetchedAt} />
          <div className="bi-table report-responsive"><table><thead><tr><th>الصنف</th><th>الربح الإجمالي</th><th>العملة</th></tr></thead>
            <tbody>{profit.data.rows.map((r, i) => <tr key={i}>
              <td data-label="الصنف"><span className="management-item"><strong>{r.item_name || "اسم غير متاح"}</strong><code>{r.item_code ?? "—"}</code></span></td>
              <td data-label="الربح الإجمالي">{r.gross_profit == null ? "—" : reportNumber(Number(r.gross_profit))}</td>
              <td data-label="العملة">{r.currency ?? "غير محددة"}</td>
            </tr>)}</tbody></table></div></>}
      </div>
    </>}
  </main>;
}

"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import ExcelJS from "exceljs";
import { createClient } from "@/lib/supabase/client";
import { toWesternDigits } from "@/lib/digits";

type Line = { id: string; line_type: "allowance" | "deduction"; description: string; amount: number; source_event_id: string | null; created_at: string };
export type PayrollItem = { id: string; employee_id: string; employee_number: string; employee_name: string; salary_amount: number | null; payroll_lines: Line[] };
type Run = { id: string; period_month: string; branch_id: string; status: "draft" | "approved"; created_by: string; created_at: string; approved_by: string | null; approved_at: string | null };
type Branch = { id: string; name: string };
type LineDraft = { type: "allowance" | "deduction"; description: string; amount: string };

const currency = (value: number) => value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const monthLabel = (value: string) => {
  const [year, month] = value.split("-").map(Number);
  return new Intl.DateTimeFormat("ar-LY", { month: "long", year: "numeric", timeZone: "Africa/Tripoli" }).format(new Date(Date.UTC(year, month - 1, 15)));
};
const rowTotals = (item: PayrollItem) => {
  const additions = item.payroll_lines.filter((line) => line.line_type === "allowance").reduce((sum, line) => sum + Number(line.amount), 0);
  const deductions = item.payroll_lines.filter((line) => line.line_type === "deduction").reduce((sum, line) => sum + Number(line.amount), 0);
  return { additions, deductions, net: Number(item.salary_amount ?? 0) + additions - deductions };
};

export default function PayrollWorkspace({ month, branchId, branchName, branches, run, items, canManage }: { month: string; branchId: string; branchName: string; branches: Branch[]; run: Run | null; items: PayrollItem[]; canManage: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [lineDrafts, setLineDrafts] = useState<Record<string, LineDraft>>({});
  const [busyEmployee, setBusyEmployee] = useState<string | null>(null);
  const totals = useMemo(() => items.reduce((sum, item) => { const row = rowTotals(item); sum.salary += Number(item.salary_amount ?? 0); sum.additions += row.additions; sum.deductions += row.deductions; sum.net += row.net; return sum; }, { salary: 0, additions: 0, deductions: 0, net: 0 }), [items]);
  const missingSalary = items.filter((item) => item.salary_amount == null).length;
  const approved = run?.status === "approved";

  function navigate(nextMonth: string, nextBranch = branchId) {
    const query = new URLSearchParams({ month: nextMonth });
    if (nextBranch) query.set("branch", nextBranch);
    router.push(`/payroll?${query.toString()}`);
  }

  async function createDraft() {
    if (!branchId || busy) return;
    setBusy(true); setMessage("");
    try {
      const supabase = createClient();
      const { data, error } = await supabase.rpc("create_payroll_draft", { p_period_month: `${month}-01`, p_branch_id: branchId });
      if (error) throw error;
      setMessage("تم تجهيز مسودة الراتب من الرواتب المسجلة والخصومات المعتمدة. راجعها قبل الاعتماد.");
      router.refresh();
      if (typeof data === "string") setExpanded(null);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "تعذر تجهيز مسودة الرواتب.");
    } finally { setBusy(false); }
  }

  async function addLine(item: PayrollItem) {
    const draft = lineDrafts[item.id] ?? { type: "allowance", description: "", amount: "" };
    const amount = Number(draft.amount);
    if (!draft.description.trim() || !Number.isFinite(amount) || amount <= 0) { setMessage("أدخل وصفًا واضحًا ومبلغًا أكبر من صفر."); return; }
    setBusyEmployee(item.id); setMessage("");
    try {
      const supabase = createClient();
      const { error } = await supabase.rpc("add_payroll_line", { p_payroll_run_id: run?.id, p_employee_id: item.employee_id, p_line_type: draft.type, p_description: draft.description.trim(), p_amount: amount });
      if (error) throw error;
      setLineDrafts((current) => ({ ...current, [item.id]: { type: "allowance", description: "", amount: "" } }));
      setMessage("تمت إضافة البند للمسودة وتسجيله في سجل التدقيق.");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "تعذر إضافة البند.");
    } finally { setBusyEmployee(null); }
  }

  async function removeLine(line: Line, employeeId: string) {
    if (line.source_event_id || !window.confirm("حذف هذا البند اليدوي من مسودة الراتب؟")) return;
    setBusyEmployee(employeeId); setMessage("");
    try {
      const supabase = createClient();
      const { error } = await supabase.rpc("remove_payroll_line", { p_payroll_line_id: line.id });
      if (error) throw error;
      setMessage("تم حذف البند اليدوي من المسودة وتسجيل ذلك في سجل التدقيق.");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "تعذر حذف البند اليدوي.");
    } finally { setBusyEmployee(null); }
  }

  async function approve() {
    if (!run || busy || missingSalary) return;
    if (!window.confirm("تأكيد اعتماد كشف الرواتب؟ سيُقفل التعديل على هذه المسودة، ولا ينفذ النظام أي تحويل مالي.")) return;
    setBusy(true); setMessage("");
    try {
      const supabase = createClient();
      const { error } = await supabase.rpc("approve_payroll_run", { p_payroll_run_id: run.id });
      if (error) throw error;
      setMessage("تم اعتماد كشف الرواتب وتسجيل المسؤول وتاريخ الاعتماد.");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "تعذر اعتماد كشف الرواتب.");
    } finally { setBusy(false); }
  }

  async function exportExcel() {
    if (!items.length) return;
    setBusy(true); setMessage("");
    try {
      const workbook = new ExcelJS.Workbook();
      workbook.creator = "نظام الموارد البشرية - قرارة";
      const sheet = workbook.addWorksheet("كشف الرواتب", { views: [{ rightToLeft: true, state: "frozen", ySplit: 4 }] });
      sheet.columns = [
        { header: "الكود الوظيفي", key: "number", width: 20 }, { header: "اسم الموظف", key: "name", width: 32 },
        { header: "الراتب الأساسي (د.ل)", key: "salary", width: 22 }, { header: "الإضافات (د.ل)", key: "additions", width: 18 },
        { header: "الخصومات (د.ل)", key: "deductions", width: 18 }, { header: "الصافي (د.ل)", key: "net", width: 18 }, { header: "تفاصيل البنود", key: "details", width: 60 },
      ];
      sheet.mergeCells("A1:G1"); sheet.getCell("A1").value = `كشف رواتب ${monthLabel(month)} · ${branchName}`;
      sheet.mergeCells("A2:G2"); sheet.getCell("A2").value = `الحالة: ${approved ? "معتمد" : "مسودة للمراجعة"} · جميع القيم بالدينار الليبي`;
      sheet.getRow(1).font = { bold: true, size: 16, color: { argb: "FFFFFFFF" } }; sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF173B5D" } };
      sheet.getRow(2).font = { italic: true, color: { argb: "FF60758B" } };
      sheet.getRow(3).values = ["الكود الوظيفي", "اسم الموظف", "الراتب الأساسي (د.ل)", "الإضافات (د.ل)", "الخصومات (د.ل)", "الصافي (د.ل)", "تفاصيل البنود"];
      sheet.getRow(3).font = { bold: true, color: { argb: "FFFFFFFF" } }; sheet.getRow(3).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2A668B" } };
      for (const item of items) {
        const sums = rowTotals(item);
        const lines = item.payroll_lines.map((line) => `${line.line_type === "allowance" ? "إضافة" : "خصم"}: ${line.description} — ${currency(Number(line.amount))} د.ل${line.source_event_id ? " (طلب معتمد)" : ""}`).join("\n");
        sheet.addRow([toWesternDigits(item.employee_number), toWesternDigits(item.employee_name), item.salary_amount == null ? "غير مسجل" : Number(item.salary_amount), sums.additions, sums.deductions, sums.net, lines || "—"]);
      }
      sheet.addRow(["الإجمالي", "", totals.salary, totals.additions, totals.deductions, totals.net, ""]);
      sheet.eachRow((row, index) => { row.alignment = { vertical: "middle", horizontal: "right", wrapText: true }; if (index >= 4) row.height = 30; });
      const buffer = await workbook.xlsx.writeBuffer();
      const url = URL.createObjectURL(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      const link = document.createElement("a"); link.href = url; link.download = `كشف-رواتب-${month}-${branchName}.xlsx`; link.click(); URL.revokeObjectURL(url);
      setMessage("تم تصدير كشف الرواتب إلى Excel.");
    } catch { setMessage("تعذر تجهيز ملف Excel."); }
    finally { setBusy(false); }
  }

  return <>
    <section className="payroll-hero"><div><span className="eyebrow">إدارة الرواتب</span><h1>مسيرات الرواتب</h1><p>مسودات شهرية بالدينار الليبي، مع إظهار مصدر كل إضافة أو خصم واعتمادها يدويًا.</p></div><div className="payroll-hero-period"><b>{monthLabel(month)}</b><span>{branchName || "اختر الفرع"}</span></div></section>
    <section className="payroll-toolbar panel"><label>الشهر<input type="month" value={month} onChange={(event) => navigate(event.target.value)} /></label>{branches.length > 0 && <label>الفرع<select value={branchId} onChange={(event) => navigate(month, event.target.value)}>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></label>}<div className="payroll-actions">{run && <><button type="button" className="secondary-button" onClick={() => window.print()}>طباعة / PDF</button><button type="button" className="secondary-button" disabled={busy || !items.length} onClick={() => void exportExcel()}>{busy ? "جارٍ التصدير…" : "تصدير Excel"}</button></>}{!approved && canManage && <button type="button" className="primary-button" disabled={busy || !branchId} onClick={() => void createDraft()}>{busy ? "جارٍ تجهيز المسودة…" : run ? "تحديث المسودة" : "إنشاء مسودة الشهر"}</button>}{run && !approved && <button type="button" className="payroll-approve-button" disabled={busy || missingSalary > 0} onClick={() => void approve()}>{busy ? "جارٍ الاعتماد…" : "اعتماد كشف الرواتب"}</button>}</div></section>
    {message && <p className="payroll-message" role="status">{message}</p>}
    <div className="payroll-policy-note"><b>ضوابط المسودة</b><span>الخصومات تُسحب من طلبات الإجازة أو الخصم المعتمدة خلال الشهر. لا تُحتسب مخالفات الحضور تلقائيًا، ولا يوجد صرف أو تحويل بنكي من النظام.</span></div>
    {run ? <>
      <section className="payroll-summary" aria-label="ملخص الرواتب"><article><span>الرواتب الأساسية المسجلة</span><strong>{currency(totals.salary)} <small>د.ل</small></strong></article><article className="payroll-positive"><span>الإضافات اليدوية</span><strong>{currency(totals.additions)} <small>د.ل</small></strong></article><article className="payroll-negative"><span>الخصومات المعتمدة والمدخلة</span><strong>{currency(totals.deductions)} <small>د.ل</small></strong></article><article className="payroll-net"><span>صافي المسودة</span><strong>{currency(totals.net)} <small>د.ل</small></strong></article></section>
      <section className="payroll-ledger panel"><header className="payroll-ledger-heading"><div><h2>كشف الموظفين</h2><p>{items.length} موظفًا · {approved ? "معتمد ومقفل" : "مسودة قابلة للمراجعة والتعديل"}</p></div><span className={`payroll-status ${approved ? "approved" : "draft"}`}>{approved ? "معتمد" : "مسودة"}</span></header>
        {missingSalary > 0 && <p className="payroll-warning">يوجد {toWesternDigits(missingSalary)} موظفين دون راتب مسجل. حدّث بيانات الراتب ثم اضغط «تحديث المسودة» قبل الاعتماد.</p>}
        {items.length ? <div className="payroll-rows">{items.map((item) => {
          const sums = rowTotals(item); const draft = lineDrafts[item.id] ?? { type: "allowance" as const, description: "", amount: "" };
          return <article key={item.id} className="payroll-row">
            <button className="payroll-row-summary" type="button" aria-expanded={expanded === item.id} onClick={() => setExpanded((current) => current === item.id ? null : item.id)}>
              <span className="payroll-person"><strong>{item.employee_name}</strong><small>{toWesternDigits(item.employee_number)}</small></span>
              <span><small>الأساسي</small><b>{item.salary_amount == null ? "غير مسجل" : `${currency(Number(item.salary_amount))} د.ل`}</b></span>
              <span><small>الإضافات</small><b>{currency(sums.additions)} د.ل</b></span>
              <span><small>الخصومات</small><b className="payroll-amount-negative">{currency(sums.deductions)} د.ل</b></span>
              <span><small>الصافي</small><b className="payroll-amount-net">{currency(sums.net)} د.ل</b></span>
              <span className="payroll-expand-icon">{expanded === item.id ? "−" : "+"}</span>
            </button>
            {expanded === item.id && <div className="payroll-row-details"><div className="payroll-lines"><h3>تفاصيل الراتب</h3>{item.payroll_lines.length ? item.payroll_lines.map((line) => <div className="payroll-line" key={line.id}><span className={line.line_type === "allowance" ? "positive" : "negative"}>{line.line_type === "allowance" ? "إضافة" : "خصم"}</span><b>{line.description}</b><strong>{currency(Number(line.amount))} د.ل</strong>{line.source_event_id && <small>مرتبط بطلب معتمد</small>}{!approved && !line.source_event_id && <button className="payroll-remove-line" type="button" disabled={busyEmployee === item.id} onClick={() => void removeLine(line, item.id)}>حذف</button>}</div>) : <p>لا توجد إضافات أو خصومات مسجلة.</p>}</div>
              {!approved && <div className="payroll-add-line"><h3>إضافة بند للمسودة</h3><div className="payroll-add-form"><label>النوع<select value={draft.type} onChange={(event) => setLineDrafts((current) => ({ ...current, [item.id]: { ...draft, type: event.target.value as LineDraft["type"] } }))}><option value="allowance">إضافة</option><option value="deduction">خصم</option></select></label><label>المبلغ بالدينار<input type="number" min="0.01" step="0.01" value={draft.amount} onChange={(event) => setLineDrafts((current) => ({ ...current, [item.id]: { ...draft, amount: event.target.value } }))} placeholder="0.00" /></label><label className="payroll-description">السبب / الوصف<input value={draft.description} onChange={(event) => setLineDrafts((current) => ({ ...current, [item.id]: { ...draft, description: event.target.value } }))} maxLength={500} placeholder="مثال: بدل نقل معتمد" /></label><button type="button" className="primary-button" disabled={busyEmployee === item.id} onClick={() => void addLine(item)}>{busyEmployee === item.id ? "جارٍ الحفظ…" : "إضافة البند"}</button></div><small>يُحفظ اسم من أضاف البند ووقته في سجل التدقيق. لا يمكن تعديله بعد اعتماد الكشف.</small></div>}
            </div>}
          </article>;
        })}</div> : <p className="payroll-empty">المسودة موجودة لكن لا توجد موظفون نشطون أو في إجازة على هذا الفرع.</p>}
        {!approved && <footer className="payroll-run-footer"><span>اعتماد الكشف يقفل التعديلات فقط؛ لا ينفذ صرفًا ماليًا.</span><strong>الصافي: {currency(totals.net)} د.ل</strong></footer>}
      </section>
    </> : <section className="payroll-empty-state panel"><span aria-hidden="true">د.ل</span><h2>لا توجد مسودة لهذا الشهر</h2><p>أنشئ المسودة لقراءة الرواتب المسجلة والخصومات المعتمدة لهذا الفرع، ثم راجع كل بند قبل الاعتماد.</p>{!branchId ? <small>لا يوجد فرع محدد لهذا الحساب.</small> : <button type="button" className="primary-button" disabled={busy} onClick={() => void createDraft()}>{busy ? "جارٍ تجهيز المسودة…" : "إنشاء مسودة الشهر"}</button>}</section>}
  </>;
}

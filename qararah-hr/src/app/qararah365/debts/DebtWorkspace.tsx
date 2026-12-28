"use client";

import { useState, type FormEvent } from "react";
import type { DebtReport, DebtRow } from "@/lib/erpnext-debts";
import CustomerDirectory from "./CustomerDirectory";
import FollowupEditor from "./FollowupEditor";
import { Freshness, ReportBrief, ReportPrintButtons, reportNumber, reportSourceLabel, type CacheInfo } from "../ReportPresentation";

const format = new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 3 });
function overdueAt(row: DebtRow, days: number) {
  return row.aging.filter(entry => entry.days >= days).reduce((sum, entry) => sum + entry.amount, 0);
}
function totals(rows: DebtRow[], days: number) {
  const currencies = new Map<string, { balance: number; overdue: number }>();
  for (const row of rows) {
    const current = currencies.get(row.currency) ?? { balance: 0, overdue: 0 };
    current.balance += row.balance;
    current.overdue += overdueAt(row, days);
    currencies.set(row.currency, current);
  }
  return [...currencies].map(([currency, values]) => ({ currency, ...values }));
}

export default function DebtWorkspace({ branches, canManage }: { canManage: boolean; branches: { id: string; name: string; configured: boolean }[] }) {
  const today = new Date().toISOString().slice(0, 10);
  const [branch, setBranch] = useState(branches[0].id);
  const [date, setDate] = useState(today);
  const [report, setReport] = useState<(DebtReport & { _cache?: CacheInfo }) | null>(null);
  const [force, setForce] = useState(false);
  const [days, setDays] = useState(30);
  const [mode, setMode] = useState("due");
  const [group, setGroup] = useState("all");
  const [minimum, setMinimum] = useState(0);
  const [sort, setSort] = useState("balance");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<string[]>([]);
  const [tab, setTab] = useState("debts");
  const [phoneFilter, setPhoneFilter] = useState("all");
  const [activity, setActivity] = useState("all");
  const [followup, setFollowup] = useState<DebtRow | null>(null);
  const [noticeLimit, setNoticeLimit] = useState(10000);
  const groups = [...new Set(report?.rows.map(row => row.group) ?? [])].sort();
  const rows = (report?.rows ?? []).filter(row =>
    (group === "all" || row.group === group) && row.balance >= minimum &&
    (report?.directoryAvailable === false || phoneFilter === "all" || (phoneFilter === "missing" ? !row.phone : Boolean(row.phone))) &&
    (activity === "all" || !report?.activityAvailable || (activity === "active" ? row.active : !row.active)) &&
    (mode === "all" || (mode === "due" ? overdueAt(row, days) > 0 : row.daysSincePayment !== null && row.daysSincePayment >= days))
  ).sort((a, b) => sort === "age" ? (b.age ?? -1) - (a.age ?? -1) : b.balance - a.balance);
  const groupRows = [...new Set(rows.map(row => row.group))].map(name => {
    const members = rows.filter(row => row.group === name);
    return { name, count: members.length, totals: totals(members, days) };
  });
  async function run(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(""); setReport(null); setSelected([]); setDrafts([]); setGroup("all");
    try {
      const response = await fetch("/api/qararah365/debts?" + new URLSearchParams({ branch, date, refresh: force ? "1" : "0" }), { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setReport(data);
      setForce(false);
      if (!data.agingAvailable) setMode("all");
      if (data.directoryAvailable === false) { setTab("debts"); setPhoneFilter("all"); }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "تعذر جلب التقرير."); }
    finally { setBusy(false); }
  }
  async function exportExcel() {
    if (!report) return;
    try {
      const Excel = (await import("exceljs")).default;
      const book = new Excel.Workbook();
      const summary = book.addWorksheet("المجموعات", { views: [{ rightToLeft: true }] });
      summary.addRow(["المجموعة", "عدد العملاء", "العملة", "المديونية", "المتأخر حسب الأيام"]);
      for (const entry of groupRows) for (const total of entry.totals)
        summary.addRow([entry.name, entry.count, total.currency, total.balance, report.agingAvailable ? total.overdue : ""]);
      const details = book.addWorksheet("العملاء", { views: [{ rightToLeft: true }] });
      details.addRow(["العميل", "الهاتف", "المجموعة", "العملة", "المديونية", "آخر دفعة", "أيام دون سداد", "المتأخر حسب الأيام"]);
      for (const row of rows) details.addRow([row.name, row.phone ?? "", row.group, row.currency, row.balance, row.lastPayment ?? "", row.daysSincePayment ?? "", report.agingAvailable ? overdueAt(row, days) : ""]);
      for (const sheet of [summary, details]) {
        sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
        sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF176E65" } };
        sheet.columns.forEach(column => { column.width = 24; });
      }
      const blob = new Blob([new Uint8Array(await book.xlsx.writeBuffer())], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a"); link.href = url; link.download = "Qararah-Debts.xlsx"; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { setError("تعذر تصدير Excel."); }
  }
  return <main className="bi-page page-content" dir="rtl">
    <header><p className="bi-eyebrow">قرارة 365 — ذكاء الأعمال</p><h1>متابعة المديونيات</h1>
      <a className="bi-report-link" href="/qararah365/group-collections?view=customers">كشف مديونية الزبائن السنوي</a>{" · "}
      <a className="bi-report-link" href="/qararah365/group-collections">مديونية وتحصيل مجموعات العملاء</a></header>
    <form className="bi-filters" onSubmit={run}>
      <label>الفرع<select value={branch} onChange={event => setBranch(event.target.value)}>{branches.map(item => <option key={item.id} value={item.id} disabled={!item.configured}>{item.name}</option>)}</select></label>
      <label>تاريخ التقرير<input type="date" required value={date} onChange={event => setDate(event.target.value)} /></label>
      <label><span><input type="checkbox" checked={force} onChange={e => setForce(e.target.checked)} /> تحديث مباشر</span></label>
      <button disabled={busy}>{busy ? "جارٍ الجلب…" : "جلب الذمم من ERPNext"}</button>
    </form>
    {error && <p role="alert" className="bi-error">{error}</p>}
    {report && <>
      <Freshness cache={report._cache} fetchedAt={report.fetchedAt} />
      <ReportBrief title="متابعة المديونيات" source={report.branch + " · " + reportSourceLabel(report._cache) + " · " + report.date} date={report.fetchedAt}
        points={[
          "عدد العملاء المطابقين للفلاتر " + reportNumber(rows.length) + ".",
          ...totals(rows, days).map(t => "إجمالي المديونية " + reportNumber(t.balance) + " " + t.currency + (report.agingAvailable ? " · المتأخر " + days + " يوماً فأكثر " + reportNumber(t.overdue) : "") + "."),
          ...(!report.agingAvailable ? ["بيانات أعمار الاستحقاق غير متاحة."] : []),
        ]} />
      <div className="bi-tools"><button onClick={() => setTab("debts")}>متابعة الديون</button>
        <button onClick={() => setTab("directory")} disabled={report.directoryAvailable === false}>دليل العملاء والمجموعات</button></div>
      {report.directoryAvailable === false && <p className="bi-error">نسخة Drive لا تحتوي دليل العملاء وأرقام الهواتف. الذمم المعروضة من دفتر العملاء فقط.</p>}
      {tab === "directory" ? <CustomerDirectory report={report} /> : <>
      <div className="bi-summary">{report.branch} · حتى {report.date}</div>
      {!report.agingAvailable && <p className="bi-error">تعذر جلب أعمار الذمم. متابعة التأخر عن الاستحقاق غير متاحة.</p>}
      <div className="bi-filters">
        <label>مجموعة العميل<select value={group} onChange={event => setGroup(event.target.value)}><option value="all">كل المجموعات</option>{groups.map(name => <option key={name}>{name}</option>)}</select></label>
        <label>المعيار<select value={mode} onChange={event => setMode(event.target.value)}><option value="all">كل المدينين</option><option value="due" disabled={!report.agingAvailable}>أيام بعد الاستحقاق</option><option value="payment">أيام منذ آخر دفعة</option></select></label>
        <label>عدد الأيام<input type="number" min="0" max="36500" value={days} onChange={event => setDays(Math.max(0, Number(event.target.value)))} /></label>
        <label>أقل مديونية<input type="number" min="0" value={minimum} onChange={event => setMinimum(Math.max(0, Number(event.target.value)))} /></label>
        <label>الترتيب<select value={sort} onChange={event => setSort(event.target.value)}><option value="balance">أعلى مديونية</option><option value="age">أقدم استحقاق</option></select></label>
        <label>الهاتف<select value={phoneFilter} disabled={report.directoryAvailable === false} onChange={event => setPhoneFilter(event.target.value)}><option value="all">الكل</option><option value="missing">دون هاتف</option><option value="present">لديه هاتف</option></select></label>
        <label>النشاط خلال 90 يوماً<select value={activity} onChange={event => setActivity(event.target.value)} disabled={!report.activityAvailable}><option value="all">الكل</option><option value="active">نشط</option><option value="inactive">غير نشط</option></select></label>
        <label>حد تنبيه المديونية<input type="number" min="0" value={noticeLimit} onChange={event => setNoticeLimit(Math.max(0, Number(event.target.value)))} /></label>
      </div>
      <p role="status">عملاء فوق حد التنبيه في النتائج الحالية {rows.filter(row => row.balance > noticeLimit).length}</p>
      <div className="bi-cards"><article><span>عدد العملاء المطابقين</span><strong>{format.format(rows.length)}</strong></article>
        {totals(rows, days).map(total => <article key={total.currency}><span>المديونية · {total.currency}</span><strong>{format.format(total.balance)}</strong></article>)}
        {report.agingAvailable && totals(rows, days).map(total => <article key={"due"+total.currency}><span>متأخر {days} يوم فأكثر · {total.currency}</span><strong>{format.format(total.overdue)}</strong></article>)}
      </div>
      <h2>ملخص المجموعات</h2>
      <div className="bi-cards">{groupRows.map(item => <article key={item.name}><strong>{item.name}</strong><span>{item.count} عميل</span>
        {item.totals.map(total => <span key={total.currency}>{format.format(total.balance)} {total.currency}</span>)}
        <button onClick={() => setGroup(item.name)}>عرض المجموعة</button></article>)}</div>
      <div className="bi-tools"><button onClick={() => void exportExcel()} disabled={!rows.length}>تصدير Excel</button>
        <button disabled={!selected.length} onClick={() => setDrafts(rows.filter(row => selected.includes(row.id)).map(row => `السلام عليكم ${row.name}، نرجو مراجعة رصيدكم المستحق ${format.format(row.balance)} ${row.currency} بتاريخ ${report.date}. نشكركم على تعاونكم. إدارة قرارة.`))}>تجهيز رسائل المحددين</button>
      </div>
      <ReportPrintButtons />
      <div className="report-detail">
      {drafts.map((draft, index) => <p key={index} className="bi-summary">{draft}</p>)}
      <div className="bi-table report-responsive"><table><thead><tr><th>تحديد</th><th>العميل</th><th>الهاتف</th><th>المجموعة</th><th>المديونية</th><th>العملة</th><th>آخر دفعة</th><th>أيام دون سداد</th><th>المتأخر حسب الأيام</th>{canManage && <th>المتابعة</th>}</tr></thead>
        <tbody>{rows.map(row => <tr key={row.id}><td data-label="تحديد"><input type="checkbox" checked={selected.includes(row.id)} onChange={event => setSelected(current => event.target.checked ? [...current, row.id] : current.filter(id => id !== row.id))} /></td>
          <td data-label="العميل">{row.name}</td><td data-label="الهاتف"><span dir="ltr">{row.phone ?? "—"}</span> {row.phone && <button onClick={() => void navigator.clipboard.writeText(row.phone!).catch(() => setError("تعذر نسخ الرقم."))}>نسخ</button>}</td><td data-label="المجموعة">{row.group}</td><td data-label="المديونية">{format.format(row.balance)} {row.balance > noticeLimit && <span title="فوق حد التنبيه">⚠</span>}</td><td data-label="العملة">{row.currency}</td><td data-label="آخر دفعة">{row.lastPayment ?? "غير متاح"}</td>
          <td data-label="أيام دون سداد">{row.daysSincePayment ?? "غير متاح"}</td><td data-label="المتأخر حسب الأيام">{report.agingAvailable ? format.format(overdueAt(row, days)) : "غير متاح"}</td>{canManage && <td data-label="المتابعة"><button onClick={() => setFollowup(row)}>متابعة</button></td>}</tr>)}</tbody></table></div>
      {followup && <FollowupEditor key={followup.id} row={followup} branch={report.branchId} close={() => setFollowup(null)} />}
      </div>
      </>}
    </>}
  </main>;
}

"use client";

import { useMemo, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

export type CollectionBranch = { id: string; name: string };
export type CollectionEmployee = { id: string; employee_number: string; full_name: string; branch_id: string; branch_name: string };
type RelatedEmployee = { id: string; employee_number: string; full_name: string | null; first_name: string; last_name: string | null } | null;
export type CollectionAccount = {
  id: string; branch_id: string; erp_customer_code: string | null; customer_name: string; outstanding_amount: number;
  as_of_date: string; due_date: string | null; assigned_employee_id: string | null;
  status: "open" | "contacted" | "promise_to_pay" | "disputed" | "closed";
  next_follow_up_at: string | null; next_action: string | null; source_file_name: string | null; source_drive_file_id: string | null;
  updated_at: string; branch: { name: string } | null; employee: RelatedEmployee;
};
export type CollectionFollowup = {
  id: string; account_id: string; contacted_at: string; contact_method: string; outcome: string; details: string;
  amount_collected: number; next_follow_up_at: string | null; next_action: string | null; created_by: string;
  creator: { full_name: string | null } | null;
};

const currency = (amount: number) => new Intl.NumberFormat("ar-LY", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);
const statusLabels: Record<CollectionAccount["status"], string> = { open: "مفتوحة", contacted: "تم التواصل", promise_to_pay: "وعد بالسداد", disputed: "اعتراض / مراجعة", closed: "مغلقة" };
const methodLabels: Record<string, string> = { phone: "اتصال", visit: "زيارة", message: "رسالة", other: "أخرى" };
const outcomeLabels: Record<string, string> = { no_answer: "لم يرد", promised: "وعد بالسداد", partial_payment: "سداد جزئي", disputed: "اعتراض على المديونية", follow_up: "متابعة لاحقة", closed: "إغلاق المديونية" };
const contactDate = (value: string) => new Intl.DateTimeFormat("ar-LY", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Tripoli" }).format(new Date(value));
const empName = (row: RelatedEmployee) => row?.full_name || [row?.first_name, row?.last_name].filter(Boolean).join(" ") || "غير معيّن";
const emptyFollowup: FollowupDraft = { method: "phone", outcome: "follow_up", details: "", amount: "0", nextDate: "", nextAction: "" };

type NewAccount = { branch_id: string; customer_name: string; erp_customer_code: string; outstanding_amount: string; as_of_date: string; due_date: string; assigned_employee_id: string; source_file_name: string; source_drive_file_id: string };
type FollowupDraft = { method: string; outcome: string; details: string; amount: string; nextDate: string; nextAction: string };

export default function CollectionsWorkspace({ accounts, followups, employees, branches, canManage, userId, branchId }: {
  accounts: CollectionAccount[]; followups: CollectionFollowup[]; employees: CollectionEmployee[]; branches: CollectionBranch[];
  canManage: boolean; userId: string; branchId: string | null;
}) {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [branchFilter, setBranchFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("open");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [showNew, setShowNew] = useState(false);
  const [draft, setDraft] = useState<NewAccount>({ branch_id: branchId ?? branches[0]?.id ?? "", customer_name: "", erp_customer_code: "", outstanding_amount: "", as_of_date: new Date().toISOString().slice(0, 10), due_date: "", assigned_employee_id: "", source_file_name: "", source_drive_file_id: "" });
  const [followupDrafts, setFollowupDrafts] = useState<Record<string, FollowupDraft>>({});
  const followupsByAccount = useMemo(() => {
    const result = new Map<string, CollectionFollowup[]>();
    for (const entry of followups) result.set(entry.account_id, [...(result.get(entry.account_id) ?? []), entry]);
    return result;
  }, [followups]);
  const rows = useMemo(() => accounts.filter((account) => {
    const query = search.trim().toLocaleLowerCase("ar");
    const matchesSearch = !query || `${account.customer_name} ${account.erp_customer_code ?? ""} ${empName(account.employee)}`.toLocaleLowerCase("ar").includes(query);
    const matchesBranch = branchFilter === "all" || account.branch_id === branchFilter;
    const matchesStatus = statusFilter === "all" || (statusFilter === "open" ? account.status !== "closed" : account.status === statusFilter);
    return matchesSearch && matchesBranch && matchesStatus;
  }), [accounts, search, branchFilter, statusFilter]);
  const totals = useMemo(() => rows.reduce((sum, account) => {
    sum.open += account.status === "closed" ? 0 : Number(account.outstanding_amount);
    const collected = (followupsByAccount.get(account.id) ?? []).reduce((total, entry) => total + Number(entry.amount_collected), 0);
    sum.collected += collected;
    sum.remaining += Math.max(0, Number(account.outstanding_amount) - collected);
    if (account.status !== "closed" && account.due_date && account.due_date < new Date().toISOString().slice(0, 10)) sum.overdue++;
    return sum;
  }, { open: 0, collected: 0, remaining: 0, overdue: 0 }), [rows, followupsByAccount]);
  const availableEmployees = employees.filter((employee) => !draft.branch_id || employee.branch_id === draft.branch_id);

  function setFollowup(accountId: string, key: keyof FollowupDraft, value: string) {
    setFollowupDrafts((current) => ({ ...current, [accountId]: { ...(current[accountId] ?? emptyFollowup), [key]: value } }));
  }

  async function createAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canManage || saving) return;
    const amount = Number(draft.outstanding_amount);
    if (!draft.branch_id || draft.customer_name.trim().length < 2 || !Number.isFinite(amount) || amount < 0 || !draft.as_of_date) {
      setMessage("أكمل الفرع واسم الزبون والمبلغ وتاريخ الكشف بشكل صحيح."); return;
    }
    setSaving(true); setMessage("");
    const supabase = createClient();
    const { error } = await supabase.from("customer_collection_accounts").insert({
      branch_id: draft.branch_id,
      customer_name: draft.customer_name.trim(),
      erp_customer_code: draft.erp_customer_code.trim() || null,
      outstanding_amount: amount,
      as_of_date: draft.as_of_date,
      due_date: draft.due_date || null,
      assigned_employee_id: draft.assigned_employee_id || null,
      source_file_name: draft.source_file_name.trim() || null,
      source_drive_file_id: draft.source_drive_file_id.trim() || null,
      created_by: userId,
      updated_by: userId,
    });
    if (error) setMessage(/customer_collection_accounts|schema cache/i.test(error.message) ? "طبّق ترحيل قاعدة البيانات أولًا، ثم أعد المحاولة." : "تعذر حفظ المديونية. راجع صلاحية الفرع والموظف المكلّف.");
    else { setMessage("تمت إضافة المديونية إلى المتابعة."); setShowNew(false); setDraft((current) => ({ ...current, customer_name: "", erp_customer_code: "", outstanding_amount: "", due_date: "", assigned_employee_id: "", source_file_name: "", source_drive_file_id: "" })); router.refresh(); }
    setSaving(false);
  }

  async function saveFollowup(accountId: string) {
    const item = followupDrafts[accountId] ?? emptyFollowup;
    const amount = Number(item.amount);
    if (item.details.trim().length < 2 || !Number.isFinite(amount) || amount < 0) { setMessage("أدخل نتيجة التواصل ومبلغًا صحيحًا."); return; }
    setSaving(true); setMessage("");
    const { error } = await createClient().rpc("add_collection_followup", {
      p_account_id: accountId, p_contact_method: item.method, p_outcome: item.outcome,
      p_details: item.details.trim(), p_amount_collected: amount,
      p_next_follow_up_at: item.nextDate || null, p_next_action: item.nextAction.trim() || null,
    });
    if (error) setMessage(error.message.includes("remaining amount") ? "المبلغ المحصّل أكبر من الرصيد المتبقي حسب آخر كشف." : "تعذر حفظ المتابعة. تأكد من صلاحية الوصول أو تطبيق ترحيل قاعدة البيانات.");
    else { setMessage("تم تسجيل المتابعة والمبلغ المحصّل."); setFollowupDrafts((current) => { const next = { ...current }; delete next[accountId]; return next; }); router.refresh(); }
    setSaving(false);
  }

  async function exportExcel() {
    if (!rows.length) return;
    setSaving(true);
    try {
      const ExcelJS = (await import("exceljs")).default;
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet("متابعة المديونيات", { views: [{ rightToLeft: true, state: "frozen", ySplit: 1 }] });
      sheet.columns = [
        { header: "الفرع", key: "branch", width: 22 }, { header: "الزبون", key: "customer", width: 32 },
        { header: "كود ERPNext", key: "code", width: 18 }, { header: "المكلّف بالمتابعة", key: "employee", width: 28 },
        { header: "الرصيد حسب الكشف د.ل", key: "balance", width: 22 }, { header: "المحصّل بعد الكشف د.ل", key: "collected", width: 24 },
        { header: "المتبقي التقديري د.ل", key: "remaining", width: 23 }, { header: "تاريخ الاستحقاق", key: "due", width: 18 },
        { header: "الحالة", key: "status", width: 20 }, { header: "آخر متابعة", key: "last", width: 24 },
        { header: "الموعد القادم", key: "next", width: 18 }, { header: "الإجراء القادم", key: "action", width: 32 },
      ];
      for (const account of rows) {
        const history = followupsByAccount.get(account.id) ?? [];
        const collected = history.reduce((sum, entry) => sum + Number(entry.amount_collected), 0);
        sheet.addRow({ branch: account.branch?.name ?? "—", customer: account.customer_name, code: account.erp_customer_code, employee: empName(account.employee), balance: Number(account.outstanding_amount), collected, remaining: Math.max(0, Number(account.outstanding_amount) - collected), due: account.due_date ?? "—", status: statusLabels[account.status], last: history[0] ? contactDate(history[0].contacted_at) : "لم تتم المتابعة", next: account.next_follow_up_at ?? "—", action: account.next_action ?? "—" });
      }
      sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
      sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF173A5D" } };
      sheet.eachRow((row) => { row.alignment = { horizontal: "right", vertical: "middle", wrapText: true }; });
      const buffer = await workbook.xlsx.writeBuffer();
      const url = URL.createObjectURL(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      const link = document.createElement("a"); link.href = url; link.download = "تقرير-متابعة-المديونيات.xlsx"; link.click(); URL.revokeObjectURL(url);
      setMessage("تم تصدير تقرير المتابعة حسب الفلاتر الحالية.");
    } catch { setMessage("تعذر تجهيز ملف التقرير."); }
    finally { setSaving(false); }
  }

  return <>
    <section className="collections-hero"><div><span>متابعة التحصيل</span><h1>مديونيات الزبائن</h1><p>المصدر يبقى في Drive، وهنا تُسجّل مسؤولية المتابعة ونتيجتها والمبلغ المحصّل.</p></div><button type="button" className="collections-primary" onClick={() => setShowNew((value) => !value)} disabled={!canManage}>{showNew ? "إغلاق النموذج" : "+ إضافة مديونية"}</button></section>
    <section className="collections-summary"><article><small>الرصيد في الكشوف المعروضة</small><b>{currency(totals.open)} <em>د.ل</em></b></article><article><small>تحصيلات مسجلة بعد الكشف</small><b>{currency(totals.collected)} <em>د.ل</em></b></article><article><small>المتبقي التقديري</small><b>{currency(totals.remaining)} <em>د.ل</em></b></article><article><small>حسابات متأخرة الاستحقاق</small><b>{totals.overdue}</b></article></section>
    {message && <p className="collections-message" role="status">{message}</p>}
    {showNew && canManage && <form className="collections-form" onSubmit={(event) => void createAccount(event)}><header><h2>إضافة مديونية من كشف ERPNext</h2><p>أدخل بيانات المتابعة الأساسية، واترك ملف الكشف نفسه في Google Drive.</p></header><div className="collections-form-grid">
      <label>الفرع<select required value={draft.branch_id} onChange={(event) => setDraft((current) => ({ ...current, branch_id: event.target.value, assigned_employee_id: "" }))}><option value="">اختر الفرع</option>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></label>
      <label>اسم الزبون<input required minLength={2} maxLength={240} value={draft.customer_name} onChange={(event) => setDraft((current) => ({ ...current, customer_name: event.target.value }))}/></label>
      <label>كود الزبون في ERPNext<input value={draft.erp_customer_code} maxLength={120} onChange={(event) => setDraft((current) => ({ ...current, erp_customer_code: event.target.value }))}/></label>
      <label>الرصيد حسب الكشف، د.ل<input required type="number" min="0" step="0.01" value={draft.outstanding_amount} onChange={(event) => setDraft((current) => ({ ...current, outstanding_amount: event.target.value }))}/></label>
      <label>تاريخ الكشف<input required type="date" value={draft.as_of_date} onChange={(event) => setDraft((current) => ({ ...current, as_of_date: event.target.value }))}/></label>
      <label>تاريخ الاستحقاق إن وجد<input type="date" value={draft.due_date} onChange={(event) => setDraft((current) => ({ ...current, due_date: event.target.value }))}/></label>
      <label>مسؤول المتابعة<select value={draft.assigned_employee_id} onChange={(event) => setDraft((current) => ({ ...current, assigned_employee_id: event.target.value }))}><option value="">غير معيّن</option>{availableEmployees.map((employee) => <option key={employee.id} value={employee.id}>{employee.full_name} · {employee.employee_number}</option>)}</select></label>
      <label>اسم ملف المصدر في Drive<input value={draft.source_file_name} onChange={(event) => setDraft((current) => ({ ...current, source_file_name: event.target.value }))}/></label>
      <label>معرّف الملف في Drive (اختياري)<input value={draft.source_drive_file_id} onChange={(event) => setDraft((current) => ({ ...current, source_drive_file_id: event.target.value }))}/></label>
    </div><footer><button className="collections-primary" disabled={saving} type="submit">{saving ? "جارٍ الحفظ…" : "حفظ للمتابعة"}</button></footer></form>}
    <section className="collections-controls"><label>بحث الزبون أو الموظف<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="اسم الزبون، الكود، أو المكلّف"/></label>{branches.length > 1 && <label>الفرع<select value={branchFilter} onChange={(event) => setBranchFilter(event.target.value)}><option value="all">كل الفروع</option>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></label>}<label>الحالة<select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="open">غير مغلقة</option><option value="all">كل الحالات</option>{Object.entries(statusLabels).map(([key, value]) => <option key={key} value={key}>{value}</option>)}</select></label><button type="button" onClick={() => void exportExcel()} disabled={!rows.length || saving}>تصدير Excel</button></section>
    <section className="collections-list" aria-label="حسابات المديونية">
      {rows.length ? rows.map((account) => {
        const history = followupsByAccount.get(account.id) ?? [];
        const collected = history.reduce((sum, entry) => sum + Number(entry.amount_collected), 0);
        const remaining = Math.max(0, Number(account.outstanding_amount) - collected);
        const next = followupDrafts[account.id] ?? emptyFollowup;
        const latest = history[0];
        const overdue = account.status !== "closed" && account.due_date && account.due_date < new Date().toISOString().slice(0, 10);
        return <article className="collections-card" key={account.id}>
          <header><div><span className={`collections-state ${account.status}`}>{statusLabels[account.status]}</span>{overdue && <span className="collections-overdue">متأخرة الاستحقاق</span>}<h2>{account.customer_name}</h2><small>{account.branch?.name ?? "فرع غير محدد"}{account.erp_customer_code ? ` · ${account.erp_customer_code}` : ""}</small></div><button type="button" className="collections-expand" aria-expanded={expandedId === account.id} onClick={() => setExpandedId((current) => current === account.id ? null : account.id)}>{expandedId === account.id ? "إخفاء التفاصيل" : "التفاصيل والمتابعة"}</button></header>
          <div className="collections-card-summary"><span><small>الرصيد بالكشف · {account.as_of_date}</small><b>{currency(Number(account.outstanding_amount))} د.ل</b></span><span><small>المحصّل المسجل بعد الكشف</small><b>{currency(collected)} د.ل</b></span><span><small>المتبقي التقديري</small><b>{currency(remaining)} د.ل</b></span><span><small>المكلّف</small><b>{empName(account.employee)}</b></span></div>
          <div className="collections-next-action"><span>آخر تواصل: {latest ? `${contactDate(latest.contacted_at)} · ${outcomeLabels[latest.outcome] ?? latest.outcome}` : "لم تسجل متابعة بعد"}</span><span>الموعد القادم: {account.next_follow_up_at ?? "غير محدد"}</span><span>الإجراء: {account.next_action ?? "—"}</span></div>
          {expandedId === account.id && <div className="collections-details">
            {account.source_file_name && <p className="collections-source">مصدر الرصيد: {account.source_file_name}{account.source_drive_file_id ? ` · Drive ID: ${account.source_drive_file_id}` : ""}</p>}
            {history.length > 0 && <section className="collections-history"><h3>سجل المتابعة</h3>{history.map((entry) => <article key={entry.id}><div><b>{outcomeLabels[entry.outcome] ?? entry.outcome} · {methodLabels[entry.contact_method] ?? entry.contact_method}</b><small>{contactDate(entry.contacted_at)} · {entry.creator?.full_name ?? "مستخدم النظام"}</small></div><p>{entry.details}</p>{Number(entry.amount_collected) > 0 && <strong>تحصيل فعلي: {currency(Number(entry.amount_collected))} د.ل</strong>}{entry.next_follow_up_at && <small>المتابعة القادمة: {entry.next_follow_up_at}{entry.next_action ? ` · ${entry.next_action}` : ""}</small>}</article>)}</section>}
            {account.status !== "closed" && <section className="collections-add-followup"><h3>تسجيل متابعة جديدة</h3><div className="collections-form-grid"><label>طريقة التواصل<select value={next.method} onChange={(event) => setFollowup(account.id, "method", event.target.value)}>{Object.entries(methodLabels).map(([key, value]) => <option key={key} value={key}>{value}</option>)}</select></label><label>النتيجة<select value={next.outcome} onChange={(event) => setFollowup(account.id, "outcome", event.target.value)}>{Object.entries(outcomeLabels).map(([key, value]) => <option key={key} value={key}>{value}</option>)}</select></label><label>المبلغ المحصّل فعليًا<input type="number" min="0" max={remaining} step="0.01" value={next.amount} onChange={(event) => setFollowup(account.id, "amount", event.target.value)}/></label><label>موعد الإجراء القادم<input type="date" value={next.nextDate} onChange={(event) => setFollowup(account.id, "nextDate", event.target.value)}/></label><label>الإجراء القادم<input value={next.nextAction} onChange={(event) => setFollowup(account.id, "nextAction", event.target.value)}/></label><label className="collections-details-field">تفاصيل التواصل<textarea required minLength={2} maxLength={2000} value={next.details} onChange={(event) => setFollowup(account.id, "details", event.target.value)} placeholder="من تم التواصل معه؟ ماذا كانت النتيجة؟"/></label></div><button type="button" className="collections-primary" disabled={saving} onClick={() => void saveFollowup(account.id)}>{saving ? "جارٍ الحفظ…" : "حفظ المتابعة"}</button></section>}
          </div>}
        </article>;
      }) : <div className="collections-empty">لا توجد مديونيات تطابق الفلاتر. أضف الحسابات من كشف ERPNext لتبدأ المتابعة.</div>}
    </section>
    <p className="collections-data-note">الرصيد المعروض مأخوذ من كشف المصدر بتاريخ الكشف. التحصيلات المسجلة هنا تُخصم للعرض فقط لتقدير المتبقي؛ حدّث الرصيد بكشف ERPNext جديد قبل اتخاذ قرار مالي أو إغلاق الحساب.</p>
  </>;
}

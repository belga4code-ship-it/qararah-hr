"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import "./SalesEvaluationReviewBoard.css";

export type SalesReview = {
  id: string; employee_id: string; branch_id: string; period_month: string; target_value: number | null;
  actual_value: number; attainment_percent: number | null; proposed_score: number | null; invoice_count: number;
  returned_invoice_count: number; new_customer_count: number; collected_amount: number; size_order_count: number;
  stage_summary: Record<string, number>; source_files: { name: string; kind: string; rows: number; period: string; drive_file_id?: string | null }[];
  review_status: "pending" | "accepted" | "manual" | "review"; manager_score: number | null; manager_note: string | null;
  prepared_at: string; decided_at: string | null; decided_by: string | null; decided_by_name: string | null; employee: { full_name: string | null; first_name: string; last_name: string | null; employee_number: string; branch: { name: string } | null } | null;
};

const money = (value: number | null) => value == null ? "—" : `${new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 0 }).format(value)} د.ل`;
const statusText = { pending: "بانتظار قرار مدير الفرع", accepted: "اعتماد الدرجة المقترحة", manual: "درجة يدوية", review: "تحتاج تدقيقًا" };
const employeeLabel = (row: SalesReview) => row.employee?.full_name || [row.employee?.first_name, row.employee?.last_name].filter(Boolean).join(" ") || "موظف";

export default function SalesEvaluationReviewBoard({ rows, month, unavailable = false }: { rows: SalesReview[]; month: string; unavailable?: boolean }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const visible = rows.filter((row) => `${employeeLabel(row)} ${row.employee?.employee_number ?? ""} ${row.employee?.branch?.name ?? ""}`.toLocaleLowerCase("ar").includes(query.trim().toLocaleLowerCase("ar")));

  async function decide(row: SalesReview, form: HTMLFormElement) {
    const data = new FormData(form);
    const status = String(data.get("status"));
    const rawScore = String(data.get("score") ?? "").trim();
    const score = rawScore === "" ? null : Number(rawScore);
    const note = String(data.get("note") ?? "").trim();
    if (!["accepted", "manual", "review"].includes(status) || (score !== null && (!Number.isFinite(score) || score < 0 || score > 100))) { setMessage("اختر قرارًا صحيحًا، وأدخل درجة بين صفر و100."); return; }
    if (status === "manual" && score === null) { setMessage("أدخل الدرجة اليدوية قبل الحفظ."); return; }
    setBusyId(row.id); setMessage("");
    const { error } = await createClient().rpc("decide_sales_evaluation_review", { p_review_id: row.id, p_status: status, p_manager_score: score, p_manager_note: note || null });
    if (error) setMessage(error.message.includes("outside your permitted branch") ? "لا تملك صلاحية اعتماد نتيجة هذا الفرع." : "تعذر حفظ القرار. تأكد من تطبيق ترحيل قاعدة البيانات.");
    else { setMessage(`تم حفظ قرار ${employeeLabel(row)} مع اسم المستخدم ووقت القرار.`); router.refresh(); }
    setBusyId(null);
  }

  return <section className="sales-review-board" dir="rtl">
    <header><div><span>مراجعة مدير الفرع</span><h2>نتائج المبيعات المحفوظة</h2><p>المعايير والملفات المصدرية محفوظة كملخص فقط؛ ملفات ERPNext الأصلية تبقى في Google Drive.</p></div><label>بحث الموظف<input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="الاسم أو الرقم الوظيفي"/></label></header>
    {message && <p role="status" className="sales-review-message">{message}</p>}
    {unavailable ? <div className="sales-review-empty">يلزم تطبيق ترحيل تقييم المبيعات أولًا لتفعيل الحفظ والمراجعة.</div> : visible.length ? <div className="sales-review-list">{visible.map((row) => <article key={row.id}>
      <div className="sales-review-person"><div><b>{employeeLabel(row)}</b><small>{row.employee?.employee_number} · {row.employee?.branch?.name ?? "الفرع"} · {row.period_month.slice(0, 7)}</small></div><span className={`sales-review-status ${row.review_status}`}>{statusText[row.review_status]}</span></div>
      <div className="sales-review-metrics"><span>المستهدف<b>{money(row.target_value)}</b></span><span>المبيعات الصافية<b>{money(row.actual_value)}</b></span><span>تحقيق الهدف<b>{row.attainment_percent == null ? "—" : `${row.attainment_percent.toFixed(1)}%`}</b></span><span>الدرجة المقترحة<b>{row.proposed_score == null ? "—" : `${row.proposed_score.toFixed(1)} / 100`}</b></span><span>التحصيل المسجل<b>{money(row.collected_amount)}</b></span><span>فواتير / مرتجعات<b>{row.invoice_count} / {row.returned_invoice_count}</b></span></div>
      <details><summary>مصدر الأرقام وتفاصيل مساندة</summary><p>عملاء جدد: {row.new_customer_count} · إدخالات مقاسات مكتملة: {row.size_order_count}</p><ul>{row.source_files.map((file, index) => <li key={`${file.name}-${index}`}>{file.name} · {file.rows} صف · {file.period}{file.drive_file_id ? ` · Drive: ${file.drive_file_id}` : ""}</li>)}</ul>{Object.keys(row.stage_summary ?? {}).length > 0 && <p>{Object.entries(row.stage_summary).map(([name, count]) => `${name}: ${count}`).join(" · ")}</p>}</details>
      <form onSubmit={(event) => { event.preventDefault(); void decide(row, event.currentTarget); }}>
        <label>قرار المدير<select name="status" defaultValue={row.review_status === "pending" ? "accepted" : row.review_status}><option value="accepted">اعتماد الدرجة المقترحة</option><option value="manual">تعديل الدرجة يدويًا</option><option value="review">تحتاج تدقيقًا</option></select></label>
        <label>الدرجة النهائية /100<input name="score" type="number" min="0" max="100" step="0.1" defaultValue={row.manager_score ?? row.proposed_score ?? ""} placeholder="0–100"/></label>
        <label className="sales-review-note">ملاحظة مدير الفرع<textarea name="note" maxLength={2000} defaultValue={row.manager_note ?? ""} placeholder="سبب اعتماد الدرجة أو تعديلها، أو ما يلزم تدقيقه"/></label>
        <button type="submit" disabled={busyId === row.id}>{busyId === row.id ? "جارٍ الحفظ…" : "حفظ قرار المدير"}</button>
      </form>
      {row.decided_at && <small className="sales-review-audit">آخر قرار بواسطة {row.decided_by_name || "مستخدم النظام"} · {new Intl.DateTimeFormat("ar-LY", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Tripoli" }).format(new Date(row.decided_at))}</small>}
    </article>)}</div> : <div className="sales-review-empty">لا توجد نتائج محفوظة لشهر {month}. يرفع الموارد البشرية ملفات الشهر ويحفظ ملخصها أولًا.</div>}
  </section>;
}

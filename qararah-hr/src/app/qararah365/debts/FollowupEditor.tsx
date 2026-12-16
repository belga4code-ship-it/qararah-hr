"use client";

import { useState, type FormEvent } from "react";
import type { DebtRow } from "@/lib/erpnext-debts";

type Followup = { id: string; notes: string; outcome: string; next_date: string | null; promised_amount: number | null; assignee: string | null; created_at: string };
const outcomes: Record<string, string> = { contacted: "تم الاتصال", no_answer: "لم يرد", promise: "وعد بالسداد", disputed: "اعتراض", other: "أخرى" };

export default function FollowupEditor({ row, branch, close }: { row: DebtRow; branch: string; close: () => void }) {
  const [history, setHistory] = useState<Followup[]>([]);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  async function load() {
    try {
      const response = await fetch("/api/qararah365/followups?" + new URLSearchParams({ branch, customer: row.customerCode }), { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setHistory(data.rows);
    } catch (error) { setStatus(error instanceof Error ? error.message : "تعذر قراءة السجل."); }
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    setBusy(true); setStatus("");
    try {
      const response = await fetch("/api/qararah365/followups", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...values, branch, customer: row.customerCode, amount: values.amount ? Number(values.amount) : null }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      form.reset(); setStatus("تم حفظ المتابعة."); await load();
    } catch (error) { setStatus(error instanceof Error ? error.message : "تعذر الحفظ."); }
    finally { setBusy(false); }
  }
  return <section className="bi-summary" aria-label="سجل متابعة العميل">
    <h2>متابعة {row.name}</h2><button onClick={close}>إغلاق</button>
    <form className="bi-filters" onSubmit={save}>
      <label>نتيجة الاتصال<select name="outcome">{Object.entries(outcomes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <label>المبلغ الموعود<input name="amount" type="number" min="0" step="0.001" /></label>
      <label>موعد المتابعة أو السداد<input name="nextDate" type="date" /></label>
      <label>مسؤول المتابعة<input name="assignee" maxLength={240} /></label>
      <label>الملاحظات<input name="notes" required minLength={2} maxLength={2000} /></label>
      <button disabled={busy}>حفظ المتابعة</button><button type="button" onClick={() => void load()}>عرض السجل</button>
    </form>
    {status && <p role="status">{status}</p>}
    {history.map(entry => <p key={entry.id}>{entry.created_at.slice(0, 10)} · {outcomes[entry.outcome]} · {entry.notes} · {entry.next_date ?? ""} · {entry.promised_amount ?? ""} · {entry.assignee ?? ""}</p>)}
  </section>;
}

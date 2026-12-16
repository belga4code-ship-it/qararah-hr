"use client";

import { useState } from "react";
import type { DebtReport } from "@/lib/erpnext-debts";

const format = new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 3 });

export default function CustomerDirectory({ report }: { report: DebtReport }) {
  const [filter, setFilter] = useState("all");
  const [group, setGroup] = useState("all");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const groups = [...new Set(report.customers.map(customer => customer.group))].sort();
  const customers = report.customers.filter(customer =>
    (group === "all" || customer.group === group) &&
    (filter === "all" || (filter === "missing" && !customer.phone) ||
      (filter === "active" && customer.active) || (filter === "disabled" && !customer.enabled)) &&
    (customer.name + " " + customer.code + " " + (customer.phone ?? "")).toLowerCase().includes(search.toLowerCase())
  );
  async function copyPhone(phone: string) {
    try { await navigator.clipboard.writeText(phone); setStatus("تم نسخ الرقم."); }
    catch { setStatus("تعذر نسخ الرقم."); }
  }
  return <section>
    <h2>دليل العملاء</h2>
    <p>النشاط خلال 90 يوماً حتى تاريخ التقرير وفق فواتير البيع. المبيعات من ملخص الذمم للسنة المختارة.</p>
    {!report.activityAvailable && <p role="alert">تعذر التحقق من نشاط المبيعات.</p>}
    <div className="bi-cards">{groups.map(name => {
      const members = report.customers.filter(customer => customer.group === name);
      const currencies = [...new Set(members.map(customer => customer.currency).filter(Boolean))];
      return <article key={name}><strong>{name}</strong><span>المسجلون {members.length}</span>
        <span>المفعّلون {members.filter(customer => customer.enabled).length}</span>
        <span>النشطون {report.activityAvailable ? members.filter(customer => customer.active).length : "غير متاح"}</span>
        <span>دون هاتف {members.filter(customer => !customer.phone).length}</span>
        {currencies.map(currency => <span key={currency}>المبيعات {format.format(members.filter(c => c.currency === currency).reduce((sum, c) => sum + c.sales, 0))} · المديونية {format.format(members.filter(c => c.currency === currency).reduce((sum, c) => sum + c.balance, 0))} {currency}</span>)}
        <button onClick={() => setGroup(name)}>عرض المجموعة</button></article>;
    })}</div>
    <div className="bi-filters">
      <label>المجموعة<select value={group} onChange={e => setGroup(e.target.value)}><option value="all">الكل</option>{groups.map(name => <option key={name}>{name}</option>)}</select></label>
      <label>الحالة<select value={filter} onChange={e => setFilter(e.target.value)}><option value="all">الكل</option><option value="missing">دون هاتف</option><option value="active" disabled={!report.activityAvailable}>نشط خلال 90 يوماً</option><option value="disabled">معطل</option></select></label>
      <label>بحث<input value={search} onChange={e => setSearch(e.target.value)} /></label>
    </div>
    {status && <p role="status">{status}</p>}
    <div className="bi-table"><table><thead><tr><th>العميل</th><th>المجموعة</th><th>الهاتف</th><th>النشاط</th><th>المبيعات</th><th>المديونية</th><th>العملة</th></tr></thead>
      <tbody>{customers.map(customer => <tr key={customer.code}><td>{customer.name}</td><td>{customer.group}</td>
        <td><span dir="ltr">{customer.phone ?? "—"}</span> {customer.phone && <button onClick={() => void copyPhone(customer.phone!)}>نسخ</button>}</td>
        <td>{report.activityAvailable ? customer.active ? "نشط" : "غير نشط" : "غير متاح"}</td>
        <td>{format.format(customer.sales)}</td><td>{format.format(customer.balance)}</td><td>{customer.currency}</td></tr>)}</tbody></table></div>
  </section>;
}

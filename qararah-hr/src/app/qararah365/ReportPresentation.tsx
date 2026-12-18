"use client";

import Image from "next/image";

export type CacheInfo = { savedAt: string; stale: boolean; stored: boolean; source?: "live" | "cache" | "drive";
  coverage?: { from: string; to: string }; driveFileId?: string; note?: string };
export const reportNumber = (value: number) => new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 3 }).format(value);
export function reportTime(value?: string) {
  return value ? new Intl.DateTimeFormat("ar-LY", { timeZone: "Africa/Tripoli", dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : "غير متاح";
}
export function reportSourceLabel(cache?: CacheInfo) {
  if (cache?.source === "drive") return `نسخة Google Drive · محفوظة ${reportTime(cache.savedAt)}${cache.coverage ?
    ` · تغطي ${cache.coverage.from} إلى ${cache.coverage.to}` : ""}`;
  if (cache?.source === "cache") return cache.stale ? `نسخة مؤقتة قديمة · ${reportTime(cache.savedAt)}` :
    `نسخة مؤقتة حديثة · ${reportTime(cache.savedAt)}`;
  return "ERPNext مباشر";
}
export function Freshness({ cache, fetchedAt }: { cache?: CacheInfo; fetchedAt?: string }) {
  return <p className={cache?.stale ? "bi-error" : "report-freshness"} role="status">
    {cache?.source === "drive" ? "المصدر: نسخة Google Drive سليمة · تعذر التحديث من ERPNext" :
      cache?.stale ? "نسخة مؤقتة قديمة · تعذر التحديث" : cache?.source === "cache" ? "نسخة مؤقتة حديثة" : "بيانات مباشرة من ERPNext"}
    {" · "}{reportTime(cache?.savedAt || fetchedAt)}
    {cache?.source === "drive" && cache.coverage && <> · تغطي {cache.coverage.from} إلى {cache.coverage.to}</>}
    {cache?.source === "drive" && cache.note && <> · {cache.note}</>}
  </p>;
}
export function ReportBrief({ title, source, date, points }: { title: string; source: string; date?: string; points: string[] }) {
  return <section className="report-brief" aria-label="الملخص التنفيذي">
    <div className="report-cover"><Image src="/qararah-mark.jpeg" width={100} height={100} alt="" />
      <strong>قرارة 365</strong><h1>{title}</h1><p>{source}</p><p>تاريخ الاستخراج · {reportTime(date)}</p>
    </div>
    <div className="report-print-header"><Image src="/qararah-mark.jpeg" width={52} height={52} alt="" />
      <div><strong>قرارة 365 · {title}</strong><small>{source} · {reportTime(date)}</small></div>
    </div>
    <h2>الملخص التنفيذي</h2>
    <p className="report-source">المصدر · {source}</p>
    {points.length ? <ul>{points.map(point => <li key={point}>{point}</li>)}</ul> : <p>لا توجد مؤشرات كافية لهذه النتائج.</p>}
  </section>;
}
export function ReportPrintButtons({ disabled = false }: { disabled?: boolean }) {
  function print(mode: "summary" | "full") {
    document.body.dataset.qararahPrint = mode;
    const reset = () => { delete document.body.dataset.qararahPrint; };
    window.addEventListener("afterprint", reset, { once: true });
    window.print();
    setTimeout(reset, 60000);
  }
  return <div className="bi-tools report-actions">
    <button type="button" disabled={disabled} onClick={() => print("summary")}>PDF الملخص</button>
    <button type="button" disabled={disabled} onClick={() => print("full")}>PDF التقرير الكامل</button>
  </div>;
}

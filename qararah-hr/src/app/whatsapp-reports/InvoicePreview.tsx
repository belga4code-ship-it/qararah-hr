"use client";
import { useState } from "react";
import { reminderBranches, type invoiceReminders } from "@/lib/invoice-reminders";
import styles from "./workspace-classes";

export default function InvoicePreview() {
  const [branch, setBranch] = useState("sabaa");
  const [data, setData] = useState<ReturnType<typeof invoiceReminders> | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [index, setIndex] = useState(0);
  async function preview() {
    setError("");
    setData(null);
    setIndex(0);
    setBusy(true);
    try {
      const response = await fetch("/api/whatsapp-reports/admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "invoice_reminders_preview", branch }),
      });
      const result = await response.json();
      if (response.ok) setData(result);
      else setError(result.error);
    } catch {
      setError("تعذر تحميل المعاينة.");
    } finally {
      setBusy(false);
    }
  }
  const messages = data?.managers;
  return (
    <section className={styles.panel}>
      <div className={styles.sectionHeading}>
        <div>
          <h2>متابعة الفواتير كل 15 يومًا</h2>
          <p>
            معاينة فقط دون إرسال. تظهر الفواتير المفتوحة التي أكملت اليوم 15 أو 30 أو 45 يومًا وهكذا من تاريخ إصدار
            الفاتورة بتوقيت ليبيا.
          </p>
        </div>
      </div>
      <div className={styles.form}>
        <label>
          الفرع
          <select
            value={branch}
            disabled={busy}
            onChange={(e) => {
              setBranch(e.target.value);
              setData(null);
              setError("");
            }}
          >
            {reminderBranches.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button className={styles.primaryButton} disabled={busy} onClick={preview}>
          {busy ? "جارٍ جلب الفواتير…" : "معاينة تنبيهات اليوم"}
        </button>
        {error && <p role="alert">{error}</p>}
        {data && (
          <>
            <p role="status">
              {data.branch} · {data.today} · {data.invoices} فاتورة · {data.customers} عميل
            </p>
            {data.invalid > 0 && (
              <p className={styles.error}>تعذّر التحقق من بيانات {data.invalid} فاتورة، فاستُبعدت من المعاينة.</p>
            )}
            {messages?.length ? (
              <>
                <label>
                  اختيار الرسالة
                  <select value={index} onChange={(e) => setIndex(Number(e.target.value))}>
                    {messages.map((_, i) => (
                      <option key={i} value={i}>
                        رسالة {i + 1} لمدير الفرع
                      </option>
                    ))}
                  </select>
                </label>
                <pre className={styles.previewBox}>{messages[index]}</pre>
              </>
            ) : (
              <p>لا توجد فواتير مطابقة للتذكير اليوم.</p>
            )}
          </>
        )}
      </div>
    </section>
  );
}

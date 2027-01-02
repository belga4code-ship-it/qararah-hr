"use client";
import Image from "next/image";
import { useState, useRef } from "react";
import { reminderBranches, type invoiceReminders } from "@/lib/invoice-reminders";
import styles from "./workspace-classes";

export default function InvoicePreview() {
  const [branch, setBranch] = useState("sabaa");
  const [data, setData] = useState<
    | (ReturnType<typeof invoiceReminders> & {
        image: string | null;
        recipient: { name: string; suffix: string } | null;
      })
    | null
  >(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [index, setIndex] = useState(0);
  const [exact, setExact] = useState(true);
  const [sent, setSent] = useState(0);
  const sending = useRef(false);
  async function sendTest() {
    if (!data?.image || !data.recipient || data.invalid || busy || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/whatsapp-reports/admin", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Branch-Invoice-Test": "1" },
        body: JSON.stringify({
          action: "branch_invoice_test",
          branch,
          index,
          exactMilestones: exact,
          expected: data.managers[index],
          requestId: crypto.randomUUID(),
        }),
      });
      const result = await response.json();
      if (response.ok && result.sent) setSent((n) => n + 1);
      else setError(result.error);
    } catch {
      setError("تعذر تأكيد الإرسال. راجع السجل وواتساب.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  async function preview(selected = 0) {
    setSent(0);
    setError("");
    setData(null);
    setIndex(0);
    setBusy(true);
    try {
      const response = await fetch("/api/whatsapp-reports/admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "invoice_reminders_preview",
          branch,
          exactMilestones: exact,
          index: selected,
        }),
      });
      const result = await response.json();
      if (response.ok) {
        setIndex(result.index);
        setData(result);
      } else setError(result.error);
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
            المعاينة لا ترسل رسائل تلقائيًا. تظهر الفواتير المفتوحة التي أكملت اليوم 15 أو 30 أو 45 يومًا وهكذا من
            تاريخ إصدار الفاتورة بتوقيت ليبيا.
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
        <label>
          <input
            type="checkbox"
            checked={exact}
            disabled={busy}
            onChange={(e) => {
              setExact(e.target.checked);
              setData(null);
              setError("");
            }}
          />
          عرض الفواتير التي أكملت اليوم 15 أو 30 أو 45 يومًا فقط
        </label>
        <button className={styles.primaryButton} disabled={busy} onClick={() => preview()}>
          {busy ? "جارٍ جلب الفواتير…" : "معاينة تنبيهات اليوم"}
        </button>
        {error && <p role="alert">{error}</p>}
        {data && (
          <>
            <p role="status">
              {data.branch} · {data.today} · {data.invoices} فاتورة · {data.customers} عميل
            </p>
            <p>المطلوب للتحصيل في حدود دين الزبون بالفرع، ويُوزّع على أقدم الفواتير المطابقة أولًا.</p>
            {data.unverified > 0 && (
              <p className={styles.error}>
                استُبعدت {data.unverified} فاتورة لتعذّر التحقق من رصيد الزبون بعملة الفاتورة.
              </p>
            )}
            {data.invalid > 0 && (
              <p className={styles.error}>تعذّر التحقق من بيانات {data.invalid} فاتورة، فاستُبعدت من المعاينة.</p>
            )}
            {messages?.length ? (
              <>
                <label>
                  اختيار الرسالة
                  <select disabled={busy} value={index} onChange={(e) => preview(Number(e.target.value))}>
                    {messages.map((_, i) => (
                      <option key={i} value={i}>
                        رسالة {i + 1} لمدير الفرع
                      </option>
                    ))}
                  </select>
                </label>
                <div className={styles.previewBox}>
                  {data.image && (
                    <Image
                      unoptimized
                      src={"data:image/png;base64," + data.image}
                      alt={"ملخص فواتير الرسالة " + (index + 1) + " · " + data.branch}
                      width={1080}
                      height={568 + 154 * data.summaries[index].rows.length}
                      style={{ display: "block", width: "100%", maxWidth: 540, height: "auto", margin: "auto" }}
                    />
                  )}
                  <pre dir="rtl">
                    {messages[index]
                      .split(/(\*[^*\n]+\*)/g)
                      .map((part, i) => (i % 2 ? <strong key={i}>{part.slice(1, -1)}</strong> : part))}
                  </pre>
                </div>
                {!data.invalid && (
                  <div>
                    {data.recipient ? (
                      <p>
                        كل ضغطة ترسل الرسالة رقم {index + 1} وصورتها إلى {data.recipient.name} فقط على واتساب.
                      </p>
                    ) : (
                      <p role="alert">الإرسال غير متاح. تحقق من اتصال واتساب وتفعيل مدير الفرع ورقمه.</p>
                    )}
                    <button
                      type="button"
                      className={styles.primaryButton}
                      disabled={busy || !data.image || !data.recipient}
                      onClick={sendTest}
                    >
                      {busy
                        ? "جارٍ الإرسال…"
                        : `إرسال اختبار بالصورة لمدير ${data.branch}${data.recipient ? " · " + data.recipient.suffix : ""}`}
                    </button>
                    {sent > 0 && !error && (
                      <p role="status">أُرسل الاختبار عبر البوت. عدد الإرسالات من هذه المعاينة {sent}.</p>
                    )}
                  </div>
                )}
              </>
            ) : (
              <p>لا توجد مبالغ مؤكدة للتحصيل ضمن تنبيهات اليوم.</p>
            )}
          </>
        )}
      </div>
    </section>
  );
}

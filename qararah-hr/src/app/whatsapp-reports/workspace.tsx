"use client";
import { useCallback, useEffect, useState } from "react";
import Image from "next/image";

type Data = { settings: { enabled: boolean; phone_number: string | null; provider: "cloud" | "qr"; updated_at: string } | null;
  configured: boolean; qrAllowed: boolean; erpAccessMode: "read_only" | "elevated_pilot" | "blocked";
  users: { id: string; phone: string; name: string; branch_id: string; enabled: boolean }[];
  commands: { phrase: string; branch_id: string; format: string; enabled: boolean }[];
  logs: { sender: string; user_name: string | null; command_text: string; source: string | null;
    status: string; send_status: string; error: string | null; requested_at: string }[] };
const branches = [{ id: "sabaa", label: "السبعة" }, { id: "enbaak", label: "انباك" },
  { id: "gr", label: "الحامية GR" }, { id: "tameer", label: "التعمير" },
  { id: "ain_zara", label: "عين زارا" }, { id: "wadi_al_rabee", label: "وادي الربيع" },
  { id: "holding", label: "قرارة القابضة" }];

export default function WhatsAppReportsWorkspace() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [branch, setBranch] = useState("sabaa");
  const [phrase, setPhrase] = useState("تقرير السبعة");
  const [newCommand, setNewCommand] = useState("");
  const [preview, setPreview] = useState("");
  const [testResult, setTestResult] = useState("");
  const [connectionStatus, setConnectionStatus] = useState("لم يُفحص الاتصال بعد");
  const [qr, setQr] = useState<{ status: string; qrImage: string | null; lastConnectedAt: string | null; error: string | null } | null>(null);
  const load = useCallback(async () => {
    const response = await fetch("/api/whatsapp-reports/admin", { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    setData(result);
    setPhone(current => current || result.users?.find((user: { enabled: boolean }) => user.enabled)?.phone || "");
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => { void load().catch(e => setError(e.message)); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);
  useEffect(() => {
    if (data?.settings?.provider !== "qr") return;
    const refresh = () => { void fetch("/api/whatsapp-reports/qr", { cache: "no-store" })
      .then(response => response.json()).then(result => { if (result.status) setQr(result); }); };
    const timer = window.setTimeout(refresh, 0);
    const interval = window.setInterval(refresh, 3000);
    return () => { window.clearTimeout(timer); window.clearInterval(interval); };
  }, [data?.settings?.provider]);
  async function qrAction(action: "start" | "disconnect" | "logout") {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/whatsapp-reports/qr", { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setQr(result); await load();
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر ربط واتساب."); }
    finally { setBusy(false); }
  }
  async function act(input: Record<string, unknown>) {
    setBusy(true); setError("");
    if (input.action === "preview" || input.action === "send_test") setTestResult("وصل طلب الاختبار · جاري استخراج التقرير...");
    try {
      const response = await fetch("/api/whatsapp-reports/admin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      if (typeof result.text === "string") setPreview(result.text);
      if (input.action === "preview") setTestResult("✓ وصل الطلب · ✓ استُخرج التقرير · معاينة فقط، لم يُرسل الرد");
      if (input.action === "send_test") setTestResult("✓ وصل الطلب · ✓ استُخرج التقرير · ✓ أُرسل الرد عبر واتساب");
      if (input.action === "connection_test") setConnectionStatus(`متصل بـMeta · ${result.phone || "رقم غير معروض"}`);
      await load();
    } catch (e) {
      if (input.action === "connection_test") setConnectionStatus("فشل الاتصال");
      if (input.action === "preview" || input.action === "send_test") setTestResult("وصل الطلب · لم تكتمل العملية");
      setError(e instanceof Error ? e.message : "تعذر تنفيذ الطلب.");
    }
    finally { setBusy(false); }
  }
  return <main className="page-content" dir="rtl" style={{ maxWidth: 1100, margin: "auto" }}>
    <h1>قرارة للتقارير الإدارية</h1>
    <p>أرسل «مساعدة» لعرض أوامرك، أو «تقرير السبعة» لاستلام الملخص. يعمل أيضًا الأمر «تقرير مدير فرع السبعة».</p>
    {error && <p role="alert" style={{ color: "#a32b20" }}>{error}</p>}
    <section className="card" style={{ padding: 20, marginBottom: 18 }}><h2>إعدادات الاتصال</h2>
      <p>طريقة الربط: {data?.settings?.provider === "qr" ? "QR تجريبي غير رسمي" : "WhatsApp Business Cloud API الرسمي"}.</p>
      <p>حالة البوت: {data?.settings?.enabled ? "مفعّل" : "متوقف"} · حالة الاتصال: {data?.settings?.provider === "qr" ? (qr?.status || "غير متصل") : connectionStatus}</p>
      <p>رقم البوت المطلوب ربطه: {data?.settings?.phone_number || "غير محدد"} · آخر تغيير: {data?.settings?.updated_at || "—"}</p>
      {data?.erpAccessMode === "elevated_pilot" && <p role="alert">تنبيه: تجربة محدودة تستخدم مفتاح ERP ذي صلاحيات واسعة. لا تمنح البوت أوامر تعديل.</p>}
      {data?.settings?.provider === "cloud" && <p>رابط Webhook: <code>/api/whatsapp-reports/webhook</code>. يتم التحقق من توقيع Meta قبل استقبال الطلبات.</p>}
      <button disabled={busy || (data?.settings?.provider === "qr" ? qr?.status !== "connected" : !data?.configured)} onClick={() => void act({ action: "settings", enabled: !data?.settings?.enabled })}>
        {data?.settings?.enabled ? "إيقاف البوت" : "تشغيل البوت"}</button>
      {data?.settings?.provider === "cloud" && <button disabled={busy || !data?.configured} onClick={() => void act({ action: "connection_test" })}>فحص الاتصال بـMeta</button>}
      <div><button disabled={busy || !data?.qrAllowed} onClick={() => void qrAction("start")}>ربط واتساب عبر QR</button>
        <button disabled={busy || qr?.status === "disconnected"} onClick={() => void qrAction("disconnect")}>فصل الاتصال</button>
        <button disabled={busy || qr?.status === "disconnected"} onClick={() => void qrAction("logout")}>تسجيل خروج وإلغاء الجلسة</button></div>
      {!data?.qrAllowed && <p>يلزم ضبط مفتاح تشفير الجلسة وتفعيل خيار QR على الخادم أولًا.</p>}
      {qr?.qrImage && <div><p>امسح هذا الرمز من واتساب رقم البوت ← الأجهزة المرتبطة:</p>
        <Image src={qr.qrImage} alt="رمز ربط واتساب التجريبي" width={300} height={300} unoptimized /></div>}
      {qr?.lastConnectedAt && <p>آخر اتصال ناجح: {qr.lastConnectedAt}</p>}
      {qr?.error && <p role="alert">خطأ الاتصال: {qr.error}</p>}
      <p>ربط QR غير رسمي؛ قد تنقطع الجلسة أو يقيّد واتساب الرقم. استخدم رقم التجربة فقط.</p>
    </section>
    <section className="card" style={{ padding: 20, marginBottom: 18 }}><h2>المستخدمون والصلاحيات</h2>
      <form onSubmit={e => { e.preventDefault(); void act({ action: "user", name, phone, branch_id: branch }); }}
        style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <input aria-label="الاسم" placeholder="الاسم" value={name} onChange={e => setName(e.target.value)} required />
        <input aria-label="رقم الهاتف" placeholder="+218..." value={phone} onChange={e => setPhone(e.target.value)} required dir="ltr" />
        <select aria-label="الفرع" value={branch} onChange={e => setBranch(e.target.value)}>{branches.map(b => <option key={b.id} value={b.id}>{b.label}</option>)}</select>
        <button disabled={busy}>حفظ الرقم المصرح له</button>
      </form>
      <ul>{data?.users.map(u => <li key={u.id}>{u.name} · {u.phone} · {branches.find(b => b.id === u.branch_id)?.label} · {u.enabled ? "مفعّل" : "متوقف"}</li>)}</ul>
    </section>
    <section className="card" style={{ padding: 20, marginBottom: 18 }}><h2>الأوامر والتقارير</h2>
      <p>«مساعدة» تعرض للمستخدم المصرح له الأوامر المتاحة له فقط.</p>
      {data?.commands.map(c => <p key={c.phrase}>{c.phrase} ← تقرير مدير الفرع ({branches.find(b => b.id === c.branch_id)?.label}) · {c.format} · {c.enabled ? "مفعّل" : "متوقف"}</p>)}
      <form onSubmit={e => { e.preventDefault(); void act({ action: "command", phrase: newCommand, branch_id: branch }); }}>
        <input aria-label="أمر جديد" placeholder="أمر نصي جديد" value={newCommand} onChange={e => setNewCommand(e.target.value)} required />
        <button disabled={busy}>إضافة أمر لتقرير الفرع المحدد أعلاه</button>
      </form>
    </section>
    <section className="card" style={{ padding: 20, marginBottom: 18 }}><h2>صفحة الاختبار</h2>
      <input aria-label="رقم المستخدم للاختبار" placeholder="رقم مصرح له بصيغة +218..." value={phone} onChange={e => setPhone(e.target.value)} dir="ltr" />
      <input aria-label="الأمر" value={phrase} onChange={e => setPhrase(e.target.value)} />
      <button disabled={busy} onClick={() => void act({ action: "preview", phone, phrase })}>معاينة التقرير الحقيقي</button>
      <button disabled={busy || (data?.settings?.provider === "qr" ? qr?.status !== "connected" : !data?.configured)} onClick={() => void act({ action: "send_test", phone, phrase })}>إرسال تجربة إلى الرقم المحدد</button>
      {testResult && <p role="status">{testResult}</p>}
      {preview && <pre style={{ whiteSpace: "pre-wrap", direction: "rtl" }}>{preview}</pre>}
    </section>
    <section className="card" style={{ padding: 20 }}><h2>سجل الرسائل والعمليات</h2>
      <div style={{ overflowX: "auto" }}><table><thead><tr><th>التاريخ</th><th>المرسل</th><th>المستخدم</th><th>الأمر</th><th>المصدر</th><th>النتيجة</th><th>الإرسال</th><th>الخطأ</th></tr></thead>
        <tbody>{data?.logs.map((row, i) => <tr key={i}><td>{row.requested_at}</td><td>{row.sender}</td><td>{row.user_name || "—"}</td><td>{row.command_text}</td><td>{row.source || "—"}</td><td>{({ received: "وصل الطلب", success: "استُخرج التقرير", denied: "مرفوض", ignored: "أمر غير معروف", failed: "فشل الاستخراج" } as Record<string, string>)[row.status] || row.status}</td><td>{row.send_status === "sent" ? "أُرسل الرد" : row.send_status === "failed" ? "فشل الإرسال" : "لم يُرسل"}</td><td>{row.error || "—"}</td></tr>)}</tbody></table></div>
    </section>
  </main>;
}

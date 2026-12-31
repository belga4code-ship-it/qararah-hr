"use client";
import { useCallback, useEffect, useState } from "react";
import Image from "next/image";
import { canRunCommand, reportTypes } from "@/lib/whatsapp-report-policy";
import type { ReportAudit } from "@/lib/whatsapp-report-export";
import InvoicePreview from "./InvoicePreview";
import styles from "./workspace-classes";

type Data = { settings: { enabled: boolean; phone_number: string | null; provider: "cloud" | "qr"; updated_at: string } | null;
  configured: boolean; qrAllowed: boolean; erpAccessMode: "read_only" | "elevated_pilot" | "blocked";
  users: { id: string; phone: string; name: string; branch_id: string; enabled: boolean; allowed_commands: string[]; greet_summary: boolean; owner_mode: boolean }[];
  favorites: { phone: string; slot: number; label: string }[];
  commands: { phrase: string; report_key: string; branch_id: string; format: string; enabled: boolean }[];
  logs: { sender: string; user_name: string | null; command_text: string; source: string | null;
    status: string; send_status: string; error: string | null; requested_at: string; file_delivery?: Record<string, { generate?: string; upload_send?: string }> }[] };
const branches = [{ id: "sabaa", label: "السبعة" }, { id: "enbaak", label: "انباك" },
  { id: "gr", label: "الحامية GR" }, { id: "tameer", label: "التعمير" },
  { id: "ain_zara", label: "عين زارا" }, { id: "wadi_al_rabee", label: "وادي الربيع" },
  { id: "holding", label: "قرارة القابضة" }];
const menu = [
  ["00", "الرئيسية"], ["99", "رجوع"], ["88", "تغيير النطاق"], ["77", "تغيير الفترة"],
  ["55", "PDF"], ["44", "Excel"], ["33", "حفظ في المفضلة"], ["22", "تحديث التقرير"],
];
type Tab = "connection" | "users" | "commands" | "test" | "logs" | "invoices";
const tabs: { id: Tab; label: string }[] = [
  { id: "connection", label: "الاتصال" }, { id: "users", label: "المستخدمون والصلاحيات" },
  { id: "commands", label: "الأوامر" }, { id: "test", label: "الاختبار" }, { id: "logs", label: "السجل" }, { id: "invoices", label: "تنبيهات الفواتير" },
];
const dateLabel = (value: string | null | undefined) => value ?
  new Intl.DateTimeFormat("ar-LY", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Tripoli" }).format(new Date(value)) : "—";
const branchLabel = (id: string) => branches.find(item => item.id === id)?.label || id;
const connectionLabel = (value: string | undefined) => ({ connected: "متصل", connecting: "جاري الاتصال",
  qr: "بانتظار مسح QR", disconnected: "غير متصل" } as Record<string, string>)[value || ""] || "جارٍ الفحص";

export default function WhatsAppReportsWorkspace() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<Tab>("connection");
  const [notice, setNotice] = useState("");
  const [name, setName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [testPhone, setTestPhone] = useState("");
  const [selectedReports, setSelectedReports] = useState<string[]>(reportTypes.filter(report => report.key !== "attendance_today").map(report => report.key));
  const [branch, setBranch] = useState("sabaa");
  const [commandBranch, setCommandBranch] = useState("sabaa");
  const [phrase, setPhrase] = useState("");
  const [newCommand, setNewCommand] = useState("");
  const [newCommandReport, setNewCommandReport] = useState<string>("branch_manager");
  const [preview, setPreview] = useState("");
  const [previewAudit, setPreviewAudit] = useState<ReportAudit | null>(null);
  const [testResult, setTestResult] = useState("");
  const [connectionStatus, setConnectionStatus] = useState("لم يُفحص الاتصال بعد");
  const [qr, setQr] = useState<{ status: string; qrImage: string | null; lastConnectedAt: string | null; error: string | null } | null>(null);
  const load = useCallback(async () => {
    const response = await fetch("/api/whatsapp-reports/admin", { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    setData(result);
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
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/whatsapp-reports/qr", { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setQr(result); await load();
      setNotice(action === "start" ? "افتح واتساب رقم البوت ← الأجهزة المرتبطة ← ربط جهاز، ثم امسح رمز QR الظاهر أدناه. بعد الاتصال اضغط «تشغيل البوت»." :
        action === "disconnect" ? "فُصل الاتصال." : "أُلغيت جلسة واتساب.");
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر ربط واتساب."); }
    finally { setBusy(false); }
  }
  function changeOwner(user: Data["users"][number]) {
    const warning = user.owner_mode
      ? "سيُوقف الرقم ويفقد الوصول إلى دليل التقارير، وستُسحب جميع صلاحيات التقارير ويُوقف ملخص التحية. يلزم إعادة تفعيل الرقم يدويًا لاستخدامه مجددًا."
      : "سيحصل هذا الرقم على جميع أوامر التقارير المفعّلة لكل الفروع، بما فيها التقارير المالية، وملخص المبيعات عند التحية. لا يمنح هذا الوضع أي صلاحيات أخرى.";
    const confirmation = window.prompt(`${warning}\nللتأكيد أعد كتابة الرقم كاملًا مع علامة +\n\u2066${user.phone}\u2069`);
    if (confirmation === null) return;
    if (confirmation.trim() !== user.phone) {
      setNotice("");
      setError("رقم التأكيد غير مطابق. لم تتغير الصلاحيات.");
      return;
    }
    void act({ action: "owner_mode", phone: user.phone, confirm_phone: confirmation.trim(), enabled: !user.owner_mode });
  }

  async function act(input: Record<string, unknown>) {
    setBusy(true); setError(""); setNotice("");
    if (input.action === "preview" || input.action === "send_test") setTestResult("وصل طلب الاختبار · جاري استخراج التقرير...");
    try {
      const response = await fetch("/api/whatsapp-reports/admin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      if (typeof result.text === "string") setPreview(result.text);
      if (input.action === "preview" || input.action === "send_test") setPreviewAudit(result.audit || null);
      if (input.action === "preview") setTestResult("✓ وصل الطلب · ✓ استُخرج التقرير · معاينة فقط، لم يُرسل الرد");
      if (input.action === "send_test") setTestResult(result.hasDocument ?
        (result.formats?.length === 1 && result.formats[0] === "pdf" ?
          "✓ استُخرج التقرير · ✓ قُبل إرسال الملخص وPDF؛ تحقق من وصوله على الهاتف" :
          "✓ استُخرج التقرير · ✓ قُبل إرسال الملخص وملفي PDF وExcel؛ تحقق من وصولها على الهاتف") :
        "✓ استُخرج التقرير · ✓ قُبل إرسال الرسالة؛ تحقق من وصولها على الهاتف");
      if (input.action === "connection_test") setConnectionStatus(`متصل بـMeta · ${result.phone || "رقم غير معروض"}`);
      if (input.action === "settings") setNotice(input.enabled ? "البوت يعمل الآن." : "أُوقف البوت.");
      if (input.action === "user") setNotice("حُفظ الرقم وصلاحياته.");
      if (input.action === "owner_mode") setNotice(input.enabled
        ? "فُعّل وضع المالك وملخص المبيعات عند التحية."
        : "أُلغي وضع المالك وأُوقف الرقم وسُحبت جميع صلاحيات التقارير وأُوقف ملخص التحية.");
      if (input.action === "user_status") setNotice(input.enabled ? "فُعّل رقم المستخدم." : "أُوقف رقم المستخدم.");
      if (input.action === "greet_summary") setNotice(input.enabled ? "فُعّل ملخص المبيعات عند التحية." : "أُوقف ملخص المبيعات عند التحية.");
      if (input.action === "remove_favorite") setNotice("أُزيل التقرير من المفضلة.");
      if (input.action === "permissions") setNotice("حُدّثت صلاحيات المستخدم.");
      if (input.action === "command") setNotice("حُفظ الأمر الجديد.");
      await load();
    } catch (e) {
      if (input.action === "connection_test") setConnectionStatus("فشل الاتصال");
      if (input.action === "preview" || input.action === "send_test") setTestResult("وصل الطلب · لم تكتمل العملية");
      if (input.action === "preview" || input.action === "send_test") setPreviewAudit(null);
      setError(e instanceof Error ? e.message : "تعذر تنفيذ الطلب.");
    }
    finally { setBusy(false); }
  }
  async function download(format: "pdf" | "excel") {
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/whatsapp-reports/admin", { method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "download_file", phone: testPhone, phrase, format }) });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "تعذر إنشاء الملف.");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = format === "pdf" ? "qararah-report.pdf" : "qararah-report.xlsx";
      document.body.appendChild(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(`نُزّل ملف ${format === "pdf" ? "PDF" : "Excel"} للمعاينة.`);
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر تنزيل الملف."); }
    finally { setBusy(false); }
  }
  async function toggleBot() {
    if (!data?.settings) return;
    if (data.settings.enabled) { await act({ action: "settings", enabled: false }); return; }
    if (data.settings.provider === "qr" && qr?.status !== "connected") {
      if (!data.qrAllowed) { setError("ربط QR غير متاح. راجع إعدادات الجلسة على الخادم."); return; }
      setTab("connection");
      await qrAction("start"); return;
    }
    if (data.settings.provider === "cloud" && !data.configured) {
      setError("أكمل إعدادات WhatsApp Cloud API قبل تشغيل البوت."); return;
    }
    await act({ action: "settings", enabled: true });
  }
  const providerQr = data?.settings?.provider === "qr";
  const connected = providerQr ? qr?.status === "connected" : connectionStatus.startsWith("متصل");
  const needsQr = providerQr && qr?.status !== "connected";
  const lastRequest = data?.logs[0];
  const lastSent = data?.logs.find(log => log.send_status === "sent");
  const lastFailure = data?.logs.find(log => log.status === "failed" || log.send_status === "failed");
  const availableCommands = data?.commands.filter(command => command.enabled &&
    data.users.find(user => user.phone === testPhone)?.allowed_commands.includes(command.phrase)) || [];
  return <main className={styles.page} dir="rtl">
    <header className={styles.hero}>
      <div>
        <span className={styles.eyebrow}>قرارة HR / قناة واتساب</span>
        <h1>قرارة للتقارير الإدارية</h1>
        <p>تحكم بالاتصال والصلاحيات، وعاين التقرير الحقيقي قبل إرساله. أرسل 00 من واتساب لفتح القائمة الموحّدة حسب صلاحيات الرقم.</p>
      </div>
      <div className={styles.heroBadges}>
        <span className={data?.settings?.enabled ? styles.goodBadge : styles.mutedBadge}>
          <i /> البوت {data?.settings?.enabled ? "يعمل" : "متوقف"}
        </span>
        <span className={connected ? styles.goodBadge : styles.mutedBadge}>
          <i /> واتساب {providerQr ? connectionLabel(qr?.status) : connectionStatus}
        </span>
        <button type="button" className={styles.heroAction} disabled={busy || !data?.settings}
          onClick={() => void toggleBot()}>{data?.settings?.enabled ? "إيقاف البوت" : "تشغيل البوت"}</button>
      </div>
    </header>

    <div className={styles.summaryGrid}>
      <div className={styles.summaryCard}><span>رقم البوت</span><strong dir="ltr">{data?.settings?.phone_number || "غير محدد"}</strong><small>{providerQr ? "ربط QR تجريبي" : "WhatsApp Cloud API"}</small></div>
      <div className={styles.summaryCard}><span>الأرقام المصرح لها</span><strong>{data?.users.filter(user => user.enabled).length ?? "—"}</strong><small>من {data?.users.length ?? "—"} أرقام مسجلة</small></div>
      <div className={styles.summaryCard}><span>آخر اتصال ناجح</span><strong className={styles.dateValue}>{dateLabel(qr?.lastConnectedAt)}</strong><small>{providerQr ? "جلسة واتساب المرتبطة" : "افحص الاتصال من تبويب الاتصال"}</small></div>
      <div className={styles.summaryCard}><span>آخر طلب وصل</span><strong className={styles.dateValue}>{dateLabel(lastRequest?.requested_at)}</strong><small>{lastRequest?.command_text || "لم تصل طلبات مسجلة"}</small></div>
      <div className={styles.summaryCard}><span>آخر رد أُرسل</span><strong className={styles.dateValue}>{dateLabel(lastSent?.requested_at)}</strong><small>{lastSent?.command_text || "لا يوجد رد مرسل في السجل"}</small></div>
      <div className={styles.summaryCard}><span>آخر إخفاق</span><strong className={styles.dateValue}>{dateLabel(lastFailure?.requested_at)}</strong><small>{lastFailure?.error || "لا يوجد إخفاق في آخر 50 طلبًا"}</small></div>
    </div>

    {needsQr && <div className={styles.setupBanner} role="status">
      <span className={styles.setupNumber}>1</span>
      <div><strong>واتساب غير متصل — اربط جهازًا قبل استقبال التقارير</strong>
        <p>اضغط «عرض رمز QR»، ثم من واتساب رقم البوت افتح الأجهزة المرتبطة وامسح الرمز. بعد ظهور «متصل» اضغط «تشغيل البوت».</p></div>
      <button type="button" className={styles.secondaryButton} disabled={busy || !data?.qrAllowed}
        onClick={() => void qrAction("start")}>عرض رمز QR</button>
    </div>}

    <nav className={styles.tabs} aria-label="أقسام لوحة التقارير">
      {tabs.map(item => <button key={item.id} type="button" className={tab === item.id ? styles.activeTab : ""}
        aria-current={tab === item.id ? "page" : undefined} onClick={() => { setTab(item.id); setError(""); setNotice(""); }}>{item.label}</button>)}
    </nav>
    {error && <div className={styles.error} role="alert">{error}</div>}
    {notice && <div className={styles.notice} role="status">{notice}</div>}

    {tab === "connection" && <section className={styles.panel}>
      <div className={styles.sectionHeading}><div><span className={styles.sectionIndex}>01 / الاتصال</span><h2>اتصال واتساب وتشغيل البوت</h2>
        <p>تأكد من اتصال الرقم، ثم شغّل البوت عندما تكون جاهزًا لاستقبال الطلبات.</p></div>
        <span className={connected ? styles.goodBadge : styles.mutedBadge}><i />{providerQr ? connectionLabel(qr?.status) : connectionStatus}</span></div>
      <div className={styles.connectionGrid}>
        <div className={styles.connectionInfo}>
          <dl className={styles.infoList}>
            <div><dt>طريقة الربط</dt><dd>{providerQr ? "QR تجريبي غير رسمي" : "WhatsApp Business Cloud API"}</dd></div>
            <div><dt>رقم البوت</dt><dd dir="ltr">{data?.settings?.phone_number || "غير محدد"}</dd></div>
            <div><dt>حالة البوت</dt><dd>{data?.settings?.enabled ? "يعمل ويستقبل الأوامر" : "متوقف"}</dd></div>
            <div><dt>آخر تغيير</dt><dd>{dateLabel(data?.settings?.updated_at)}</dd></div>
            {providerQr && <div><dt>آخر اتصال ناجح</dt><dd>{dateLabel(qr?.lastConnectedAt)}</dd></div>}
          </dl>
          <div className={styles.actions}>
            <button className={data?.settings?.enabled ? styles.dangerButton : styles.primaryButton}
              disabled={busy || !data?.settings}
              onClick={() => void toggleBot()}>
              {data?.settings?.enabled ? "إيقاف البوت" : "تشغيل البوت"}</button>
            {providerQr ? <button className={styles.secondaryButton} disabled={busy || !data?.qrAllowed}
              onClick={() => void qrAction("start")}>{qr?.status === "connected" ? "إعادة الاتصال" : "ربط واتساب عبر QR"}</button> :
              <button className={styles.secondaryButton} disabled={busy || !data?.configured}
                onClick={() => void act({ action: "connection_test" })}>فحص الاتصال بـMeta</button>}
          </div>
        </div>
        <aside className={styles.sideBox}>
          <h3>جلسة واتساب</h3>
          {providerQr ? <>
            <p>إذا ظهر رمز QR، افتح واتساب رقم البوت ← الأجهزة المرتبطة ← ربط جهاز.</p>
            {qr?.qrImage && <div className={styles.qrBox}><Image src={qr.qrImage} alt="رمز ربط واتساب التجريبي" width={260} height={260} unoptimized /></div>}
            <div className={styles.actions}>
              <button className={styles.secondaryButton} disabled={busy || !qr || qr.status === "disconnected"}
                onClick={() => void qrAction("disconnect")}>فصل الاتصال</button>
              <button className={styles.textDangerButton} disabled={busy || !qr || qr.status === "disconnected"}
                onClick={() => void qrAction("logout")}>إلغاء الجلسة</button>
            </div>
            {!data?.qrAllowed && <p className={styles.warning}>يلزم تفعيل QR ومفتاح تشفير الجلسة على الخادم.</p>}
            {qr?.error && <p className={styles.warning} role="alert">خطأ الاتصال: {qr.error}</p>}
            <p className={styles.finePrint}>ربط QR غير رسمي وقد تنقطع الجلسة. استخدم رقم التجربة فقط.</p>
          </> : <p>رابط استقبال الرسائل: <code>/api/whatsapp-reports/webhook</code></p>}
        </aside>
      </div>
      {data?.erpAccessMode === "elevated_pilot" && <p className={styles.warning} role="alert">تجربة محدودة بمفتاح ERP ذي صلاحيات واسعة. لا يمنح البوت أوامر تعديل.</p>}
    </section>}

    {tab === "users" && <div className={styles.twoColumn}>
      <section className={styles.panel}>
        <div className={styles.sectionHeading}><div><span className={styles.sectionIndex}>02 / الصلاحيات</span><h2>إضافة رقم مصرح له</h2>
          <p>اختر الفرع والتقارير التي يستطيع هذا الرقم طلبها.</p></div></div>
        <form className={styles.form} onSubmit={e => { e.preventDefault(); void act({ action: "user", name, phone: newPhone, branch_id: branch, report_keys: selectedReports }); }}>
          <label>اسم المستخدم<input placeholder="مثال: مدير فرع السبعة" value={name} onChange={e => setName(e.target.value)} required /></label>
          <label>رقم واتساب<input placeholder="+218..." value={newPhone} onChange={e => setNewPhone(e.target.value)} required dir="ltr" /></label>
          <label>الفرع<select value={branch} onChange={e => setBranch(e.target.value)}>{branches.map(b => <option key={b.id} value={b.id}>{b.label}</option>)}</select></label>
          <fieldset className={styles.reportChoices}><legend>التقارير المسموحة</legend><div className={styles.choiceGrid}>
            {reportTypes.map(report => <label key={report.key} className={styles.choice}>
              <input type="checkbox" disabled={report.key === "attendance_today" && branch !== "holding"} checked={selectedReports.includes(report.key) && (report.key !== "attendance_today" || branch === "holding")}
                onChange={e => setSelectedReports(current => e.target.checked ? [...current, report.key] : current.filter(key => key !== report.key))} />
              <span>{report.label}</span></label>)}
          </div></fieldset>
          <button className={styles.primaryButton} disabled={busy}>حفظ الرقم والصلاحيات</button>
        </form>
      </section>
      <section className={styles.panel}>
        <div className={styles.sectionHeading}><div><span className={styles.sectionIndex}>الأرقام المسجلة</span><h2>المستخدمون الحاليون</h2>
          <p>افتح بطاقة المستخدم لتعديل التقارير المسموحة له.</p></div><span className={styles.count}>{data?.users.length || 0}</span></div>
        <div className={styles.userList}>{data?.users.length ? data.users.map(user => {
          const canGreet = data.commands.some(c => c.report_key === "sales_center" && canRunCommand(user, c));
          const favorites = data.favorites.filter(f => f.phone === user.phone);
          return <details className={styles.userCard} key={user.id}>
          <summary><span className={styles.avatar}>{user.name.slice(0, 1)}</span><span className={styles.userMain}><strong>{user.name}</strong>
            <small dir="ltr">{user.phone}</small></span><span className={user.enabled ? styles.goodBadge : styles.mutedBadge}>
            <i />{user.owner_mode ? "مالك التقارير" : user.enabled ? "مفعّل" : "متوقف"}</span><span className={styles.chevron}>⌄</span></summary>
          <div className={styles.userDetails}><p>الفرع: <strong>{branchLabel(user.branch_id)}</strong></p>
            <div className={styles.choiceGrid}>{reportTypes.map(report => <label key={report.key} className={styles.choice}>
              <input type="checkbox" disabled={busy || user.owner_mode || (report.key === "attendance_today" && user.branch_id !== "holding")} checked={data.commands.some(command => command.report_key === report.key &&
                (user.branch_id === "holding" || user.branch_id === command.branch_id) && user.allowed_commands.includes(command.phrase))}
                onChange={e => void act({ action: "permissions", phone: user.phone, report_key: report.key, enabled: e.target.checked })} />
              <span>{report.label}</span></label>)}</div>
            <h3>مراكز قرارة 365</h3>
            <p>فعّل كل فرع على حدة. مركز المبيعات يشمل التحصيل والعملاء، وأداء المندوبين يشمل الأرباح.
              أرسل 00 في واتساب لفتح القائمة الموحّدة. تجد الاختصارات في تبويب الأوامر.</p>
            {!data.commands.some(c => c.report_key === "sales_center") && <p>طبّق ترحيل مراكز واتساب لعرض الصلاحيات.</p>}
            <div className={styles.choiceGrid}>{data.commands.filter(c =>
              ["sales_center","reps_center"].includes(c.report_key) &&
              (user.branch_id === "holding" || user.branch_id === c.branch_id)).map(c =>
              <label key={c.phrase} className={styles.choice}>
                <input type="checkbox" disabled={busy || user.owner_mode || !c.enabled} checked={user.allowed_commands.includes(c.phrase)}
                  onChange={e => void act({ action:"permissions", phone:user.phone, report_key:c.report_key,
                    branch_id:c.branch_id, enabled:e.target.checked })} />
                <span>{c.phrase}</span>
              </label>)}</div>
            {user.branch_id === "holding" && <>
              <h3>التحية</h3>
              <label className={styles.choice}>
                <input type="checkbox" checked={user.greet_summary} disabled={busy || user.owner_mode || (!user.greet_summary && !canGreet)}
                  onChange={e => void act({ action: "greet_summary", phone: user.phone, enabled: e.target.checked })} />
                <span>إرسال ملخص المبيعات عند التحية</span>
              </label>
              {!canGreet && <p>يلزم تفعيل الرقم ومنحه صلاحية مركز المبيعات لفرع واحد على الأقل.</p>}
            </>}
            {user.branch_id === "holding" && <>
              <h3>وضع المالك</h3>
              <p>رقم واحد فقط لكل أوامر التقارير المفعّلة في جميع الفروع، بما فيها التقارير المالية، مع ملخص التحية ودون أي صلاحيات أخرى.</p>
              {user.owner_mode || !data.users.some(other => other.owner_mode)
                ? <button type="button" disabled={busy || !user.enabled}
                    className={user.owner_mode ? styles.textDangerButton : styles.secondaryButton}
                    onClick={() => changeOwner(user)}>
                    {user.owner_mode ? "إلغاء وضع المالك وإيقاف الرقم وسحب جميع صلاحيات التقارير" : "تفعيل وضع المالك"}
                  </button>
                : <p>ألغِ وضع المالك الحالي أولًا لتعيين رقم آخر.</p>}
            </>}
            <h3>المفضلة ({favorites.length}/8)</h3>
            {favorites.length ? favorites.map(f => <div className={styles.actions} key={f.slot}>
              <span>{f.slot}. <bdi>{f.label}</bdi></span>
              <button type="button" disabled={busy} className={styles.textDangerButton}
                aria-label={`إزالة ${f.label} من المفضلة`} onClick={() => {
                  if (window.confirm(`إزالة «${f.label}» من مفضلة ${user.name}؟`))
                    void act({ action: "remove_favorite", phone: user.phone, slot: f.slot });
                }}>إزالة</button>
            </div>) : <p>لم يحفظ المستخدم أي تقرير بعد.</p>}
            <button type="button" className={user.enabled ? styles.textDangerButton : styles.secondaryButton}
              disabled={busy || user.owner_mode} onClick={() => void act({ action: "user_status", phone: user.phone, enabled: !user.enabled })}>
              {user.enabled ? "إيقاف هذا الرقم" : "تفعيل هذا الرقم"}</button>
          </div>
        </details>; }) : <p className={styles.empty}>لا توجد أرقام مصرح لها بعد.</p>}</div>
      </section>
    </div>}

    {tab === "commands" && <div className={styles.twoColumn}>
      <section className={styles.panel}>
        <div className={styles.sectionHeading}><div><span className={styles.sectionIndex}>03 / الأوامر</span><h2>إضافة أمر جديد</h2>
          <p>اربط عبارة قصيرة بتقرير وفرع. تظهر فقط للمستخدم الذي يملك صلاحيتها.</p></div></div>
        <form className={styles.form} onSubmit={e => { e.preventDefault(); void act({ action: "command", phrase: newCommand, branch_id: commandBranch, report_key: newCommandReport }); }}>
          <label>الأمر النصي<input placeholder="مثال: مخزون السبعة" value={newCommand} onChange={e => setNewCommand(e.target.value)} required /></label>
          <label>نوع التقرير<select value={newCommandReport} onChange={e => { setNewCommandReport(e.target.value); if (["branch_comparison", "attendance_today"].includes(e.target.value)) setCommandBranch("holding"); }}>
            {reportTypes.map(report => <option key={report.key} value={report.key}>{report.label}</option>)}</select></label>
          <label>الفرع<select value={commandBranch} onChange={e => setCommandBranch(e.target.value)} disabled={["branch_comparison", "attendance_today"].includes(newCommandReport)}>
            {branches.map(b => <option key={b.id} value={b.id}>{b.label}</option>)}</select></label>
          <button className={styles.primaryButton} disabled={busy}>حفظ الأمر</button>
        </form>
        <p className={styles.tip}>أرسل 00 لفتح القائمة الموحّدة. تظهر لكل مستخدم الخيارات المسموحة له فقط.</p>
      </section>
      <section className={styles.panel}>
        <div className={styles.sectionHeading}><div><span className={styles.sectionIndex}>الدليل</span><h2>اختصارات القائمة الموحّدة</h2>
          <p>أرسل الرمز في واتساب أثناء تصفح التقارير.</p></div></div>
        <div className={styles.menuList}>{menu.map(([code, label]) => <div key={code}><span dir="ltr">{code}</span><strong>{label}</strong></div>)}</div>
        <details className={styles.commandDetails}><summary>عرض جميع الأوامر المسجلة ({data?.commands.length || 0})</summary>
          <div className={styles.commandList}>{data?.commands.map(command => <div key={command.phrase}>
            <strong>{command.phrase}</strong><small>{reportTypes.find(report => report.key === command.report_key)?.label || command.report_key} · {branchLabel(command.branch_id)} · {command.enabled ? "مفعّل" : "متوقف"}</small>
          </div>)}</div></details>
      </section>
    </div>}

    {tab === "invoices" && <InvoicePreview />}
    {tab === "test" && <section className={styles.panel}>
      <div className={styles.sectionHeading}><div><span className={styles.sectionIndex}>04 / الاختبار</span><h2>جرّب التقرير قبل الإرسال</h2>
        <p>اختر رقمًا مصرحًا له وأمرًا. المعاينة والتنزيل يعملان حتى عندما يكون البوت متوقفًا.</p></div></div>
      <div className={styles.testGrid}>
        <div className={styles.form}>
          <label>المستخدم للاختبار<select value={testPhone} onChange={e => { setTestPhone(e.target.value); setPhrase(""); setPreview(""); setPreviewAudit(null); }}>
            <option value="">اختر مستخدمًا مصرحًا له</option>{data?.users.filter(user => user.enabled).map(user =>
              <option key={user.id} value={user.phone}>{user.name} · {user.phone}</option>)}</select></label>
          <label>أمر جاهز<select value={availableCommands.some(command => command.phrase === phrase) ? phrase : ""}
            onChange={e => setPhrase(e.target.value)}><option value="">اختر من الأوامر المسموحة</option>
            {availableCommands.map(command => <option key={command.phrase} value={command.phrase}>{command.phrase}</option>)}</select></label>
          <label>أو اكتب الأمر<input placeholder="مثال: مركز المبيعات أو أداء المندوبين" value={phrase} onChange={e => setPhrase(e.target.value)} /></label>
          <div className={styles.actions}>
            <button className={styles.primaryButton} disabled={busy || !testPhone || !phrase.trim()}
              onClick={() => void act({ action: "preview", phone: testPhone, phrase })}>معاينة التقرير</button>
            <button className={styles.secondaryButton} disabled={busy || !testPhone || !phrase.trim()}
              onClick={() => void download("pdf")}>تنزيل PDF</button>
            <button className={styles.secondaryButton} disabled={busy || !testPhone || !phrase.trim()}
              onClick={() => void download("excel")}>تنزيل Excel</button>
          </div>
          <div className={styles.sendBox}><strong>إرسال تجربة عبر واتساب</strong>
            <p>يُرسل الملخص مع PDF وExcel إلى الرقم المختار أعلاه.</p>
            <button className={styles.primaryButton} disabled={busy || !testPhone || !phrase.trim() || !data?.settings?.enabled ||
              (providerQr ? qr?.status !== "connected" : !data?.configured)}
              onClick={() => void act({ action: "send_test", phone: testPhone, phrase })}>إرسال إلى الرقم المختار</button>
            {!data?.settings?.enabled && <small>البوت متوقف حاليًا. شغّله من تبويب الاتصال للإرسال.</small>}
          </div>
        </div>
        <aside className={styles.previewBox}><h3>معاينة الرد</h3>
          {testResult && <p className={styles.testResult} role="status">{testResult}</p>}
          {preview ? <pre>{preview}</pre> : <p className={styles.empty}>اختر مستخدمًا وأمرًا ثم اضغط «معاينة التقرير» لعرض الرد هنا.</p>}
          {previewAudit && <section className={styles.auditBox}>
            <h3>كشف مراجعة الأرقام</h3>
            <p><strong>تقرير المصدر:</strong> {previewAudit.sourceReport}</p>
            <p><strong>طريقة الحساب:</strong> {previewAudit.method}</p>
            <div className={styles.auditScroll}><table><thead><tr><th>الفترة</th><th>إجمالي المصدر</th>
              <th>مجموع التفاصيل</th><th>الفرق</th><th>العملة</th></tr></thead><tbody>
              {previewAudit.checks.map((check, index) => <tr key={index}>
                <td>{check.period}</td><td>{check.sourceTotal ?? "غير متاح"}</td>
                <td>{check.calculatedTotal}</td><td>{check.difference ?? "—"}</td><td>{check.currency}</td>
              </tr>)}</tbody></table></div>
            {previewAudit.notes.map((note, index) => <p key={index} className={styles.warning}>{note}</p>)}
          </section>}
        </aside>
      </div>
    </section>}

    {tab === "logs" && <section className={styles.panel}>
      <div className={styles.sectionHeading}><div><span className={styles.sectionIndex}>05 / السجل</span><h2>آخر الرسائل والعمليات</h2>
        <p>يعرض آخر 50 طلبًا مع النتيجة ومصدر البيانات وسبب الفشل عند حدوثه.</p></div><span className={styles.count}>{data?.logs.length || 0}</span></div>
      <div className={styles.logList}>{data?.logs.length ? data.logs.map((row, index) => <article className={styles.logCard} key={index}>
        <div className={styles.logTop}><strong>{row.command_text || "رسالة"}</strong><span className={row.status === "success" ? styles.goodBadge :
          row.status === "failed" || row.status === "denied" ? styles.badBadge : styles.mutedBadge}>
          <i />{({ received: "وصل الطلب", success: "نجح التقرير", denied: "مرفوض", ignored: "أمر غير معروف", failed: "فشل" } as Record<string, string>)[row.status] || row.status}</span></div>
        <div className={styles.logMeta}><span>{dateLabel(row.requested_at)}</span><span>{row.user_name || row.sender}</span>
          <span dir="ltr">{row.sender}</span><span>{row.source || "المصدر غير متاح"}</span>
          <span>{row.send_status === "sent" ? "أُرسل الرد" : row.send_status === "failed" ? "فشل الإرسال" : "لم يُرسل"}</span></div>
        {row.file_delivery && Object.entries(row.file_delivery).map(([file, stages]) => <div className={styles.logMeta} key={file}><span>{file === "pdf" ? "PDF" : "Excel"}</span><span>التجهيز: {({ pending: "ينتظر", running: "جارٍ", success: "نجح", failed: "فشل", skipped: "غير مطلوب" } as Record<string, string>)[stages.generate || ""] || "غير متاح"}</span><span>الرفع والإرسال: {({ pending: "ينتظر", running: "جارٍ", success: "قُبل الإرسال", failed: "فشل", skipped: "غير مطلوب" } as Record<string, string>)[stages.upload_send || ""] || "غير متاح"}</span></div>)}
        {row.error && <p className={styles.warning}>{row.error}</p>}
      </article>) : <p className={styles.empty}>لا توجد رسائل مسجلة بعد.</p>}</div>
    </section>}
  </main>;
}

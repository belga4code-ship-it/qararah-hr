"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { tripoliDate } from "@/lib/qararah-exchange";
import { syncDatasets } from "@/lib/qararah-sync-datasets";
import type { ErpSyncFile } from "@/lib/google-drive-erp";
import "./sync.css";

type Branch = { id: string; name: string; company: string; url: string; configured: boolean;
  source: "environment" | "saved"; updatedAt: string | null };
type ConnectionState = { status: "checking" | "ok" | "error"; responseMs?: number; message?: string };
type StepState = { status: "ok" | "error"; message: string };
const dateText = (value: string) => value ? new Intl.DateTimeFormat("ar-LY", {
  timeZone: "Africa/Tripoli", dateStyle: "medium", timeStyle: "short",
}).format(new Date(value)) : "—";
const sizeText = (bytes: number) => bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(2)} MB`;

function BranchConnectionEditor({ branch, disabled, onSaved }: {
  branch: Branch; disabled: boolean; onSaved: (connections: Branch[], id: string) => void;
}) {
  const [url, setUrl] = useState(branch.url);
  const [company, setCompany] = useState(branch.company);
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setError("");
    try {
      const response = await fetch("/api/qararah365/connections", {
        method: "PUT", headers: { "content-type": "application/json", "x-qararah-action": "erp-connection-save" },
        body: JSON.stringify({ branch: branch.id, url, company, apiKey, apiSecret }),
        cache: "no-store",
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "تعذر حفظ الاتصال.");
      setApiKey(""); setApiSecret("");
      onSaved(body.connections as Branch[], branch.id);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "تعذر حفظ الاتصال."); }
    finally { setSaving(false); }
  }

  if (branch.id === "misrata_cut" || branch.id === "misrata_cut_new") {
    return <p>شركة ERPNext · {branch.company} · يستخدم المصنع اتصال الرئيسي. تقدر تعدّل الاتصال من القابضة أو جي آر.</p>;
  }
  return <details className="sync-connection-editor"><summary>إعداد اتصال ERPNext لهذا الفرع</summary>
    <form onSubmit={event => void save(event)} autoComplete="off">
      <p>أدخل عنوان السيرفر واسم الشركة كما يظهر في ERPNext. اترك حقلي المفتاح وكلمة مرور API فارغين للاحتفاظ بالقيم الحالية.</p>
      {(branch.id === "holding" || branch.id === "gr") && <p>تعديل الاتصال هنا يشمل القابضة وجي آر ومصنعي القص، ويحتفظ كل فرع باسم شركته في ERPNext.</p>}
      <div className="sync-connection-fields">
        <label>عنوان سيرفر ERPNext<input type="url" required maxLength={300} value={url} placeholder="https://example.garrara.ly"
          onChange={event => setUrl(event.target.value)} disabled={disabled || saving} /></label>
        <label>اسم الشركة في ERPNext<input type="text" required maxLength={180} value={company}
          onChange={event => setCompany(event.target.value)} disabled={disabled || saving} /></label>
        <label>مفتاح API<input type="password" maxLength={256} value={apiKey} autoComplete="new-password"
          placeholder={branch.configured ? "اتركه فارغاً للاحتفاظ بالمحفوظ" : "أدخل مفتاح API"}
          onChange={event => setApiKey(event.target.value)} disabled={disabled || saving} /></label>
        <label>كلمة مرور API<input type="password" maxLength={256} value={apiSecret} autoComplete="new-password"
          placeholder={branch.configured ? "اتركها فارغة للاحتفاظ بالمحفوظ" : "أدخل كلمة مرور API"}
          onChange={event => setApiSecret(event.target.value)} disabled={disabled || saving} /></label>
      </div>
      <div className="sync-connection-footer"><span>المصدر: {branch.source === "saved" ? "محفوظ داخل HR" : branch.configured ? "إعدادات السيرفر" : "غير مربوط"}</span>
        <button type="submit" disabled={disabled || saving}>{saving ? "جارٍ الحفظ…" : "حفظ الربط واختبار الاتصال"}</button></div>
      {error && <p className="bi-error" role="alert">{error}</p>}
    </form>
  </details>;
}

export default function SyncWorkspace({ branches, oauthAvailable }: { branches: Branch[]; oauthAvailable: boolean }) {
  const [branchList, setBranchList] = useState(branches);
  const [month, setMonth] = useState(() => tripoliDate().slice(0, 7));
  const [driveReady, setDriveReady] = useState<boolean | null>(null);
  const [driveMode, setDriveMode] = useState<string | null>(null);
  const [driveEmail, setDriveEmail] = useState<string | null>(null);
  const [files, setFiles] = useState<ErpSyncFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [progress, setProgress] = useState("");
  const [connections, setConnections] = useState<Record<string, ConnectionState>>({});
  const [steps, setSteps] = useState<Record<string, StepState>>({});
  const [expandedBranches, setExpandedBranches] = useState<Record<string, boolean>>({});
  const stopRef = useRef(false);

  const refreshFiles = useCallback(async (selectedMonth: string) => {
    setLoading(true); setError("");
    try {
      const response = await fetch(`/api/qararah365/sync?month=${encodeURIComponent(selectedMonth)}`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "تعذر قراءة النسخ المحفوظة.");
      setDriveReady(Boolean(body.configured));
      setDriveMode(body.mode || null);
      setDriveEmail(body.email || null);
      setFiles(body.files || []);
    } catch (cause) { setDriveReady(null); setError(cause instanceof Error ? cause.message : "تعذر قراءة النسخ المحفوظة."); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { void refreshFiles(month); }, [month, refreshFiles]);
  useEffect(() => () => { stopRef.current = true; }, []);
  useEffect(() => {
    const result = new URLSearchParams(window.location.search).get("google");
    if (!result) return;
    if (result === "connected") setNotice("تم ربط حساب Google. تحقق من ظهوره هنا ثم ابدأ بمزامنة نوع واحد للتجربة.");
    else setError(result === "wrong-account" ? "تم اختيار حساب Google مختلف عن الحساب المخصص للنسخ." :
      result === "denied" ? "لم تكتمل موافقة Google على الربط." :
      result === "state" || result === "session" ? "انتهت جلسة الربط. سجّل الدخول من جديد ثم أعد المحاولة." :
      "تعذر إكمال ربط Google. تحقق من إعدادات OAuth وتحديث قاعدة البيانات.");
    window.history.replaceState({}, "", window.location.pathname);
  }, []);

  async function checkConnection(branch: string) {
    setConnections(current => ({ ...current, [branch]: { status: "checking" } }));
    try {
      const response = await fetch(`/api/qararah365/sync?check=${encodeURIComponent(branch)}`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "تعذر الاتصال بالفرع.");
      setConnections(current => ({ ...current, [branch]: { status: "ok", responseMs: body.responseMs } }));
      return true;
    } catch (cause) {
      setConnections(current => ({ ...current, [branch]: { status: "error",
        message: cause instanceof Error ? cause.message : "تعذر الاتصال بالفرع." } }));
      return false;
    }
  }

  async function syncBranches(selectedBranches: Branch[], selectedDatasets: typeof syncDatasets[number][] = [...syncDatasets]) {
    if (!driveReady || busy) return;
    setBusy(true); setError(""); setNotice("");
    setSteps(current => {
      const next = { ...current };
      for (const branch of selectedBranches) for (const dataset of selectedDatasets) delete next[`${branch.id}:${dataset.id}`];
      return next;
    });
    stopRef.current = false;
    let success = 0; let failed = 0;
    for (const branch of selectedBranches) {
      if (stopRef.current) break;
      setProgress(`فحص اتصال ${branch.name}`);
      if (!await checkConnection(branch.id)) { failed += selectedDatasets.length; continue; }
      for (const dataset of selectedDatasets) {
        if (stopRef.current) break;
        setProgress(`${branch.name} · ${dataset.label}`);
        try {
          const response = await fetch("/api/qararah365/sync", {
            method: "POST", headers: { "content-type": "application/json", "x-qararah-action": "erp-sync" },
            body: JSON.stringify({ action: "sync", branch: branch.id, month, dataset: dataset.id }),
          });
          const body = await response.json();
          if (!response.ok) throw new Error(body.error || "تعذرت المزامنة.");
          success++;
          setSteps(current => ({ ...current, [`${branch.id}:${dataset.id}`]: {
            status: "ok", message: `${body.file.rowCount} صف · ${sizeText(body.file.size)} · تحقق سليم`,
          } }));
        } catch (cause) {
          failed++;
          setSteps(current => ({ ...current, [`${branch.id}:${dataset.id}`]: {
            status: "error", message: cause instanceof Error ? cause.message : "تعذرت المزامنة.",
          } }));
        }
      }
      await refreshFiles(month);
    }
    setProgress(""); setBusy(false);
    setNotice(stopRef.current ? `توقفت بعد العملية الحالية. نجح ${success} نوع وتعذر ${failed}.` :
      `اكتملت المحاولة: نجح ${success} نوع وتعذر ${failed}. راجع حالة كل نوع أدناه.`);
  }

  async function verify(file: ErpSyncFile) {
    setError(""); setNotice("");
    try {
      const response = await fetch("/api/qararah365/sync", {
        method: "POST", headers: { "content-type": "application/json", "x-qararah-action": "erp-sync" },
        body: JSON.stringify({ action: "verify", fileId: file.id }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "فشل التحقق من النسخة.");
      setNotice(`نسخة ${body.verification.branch} سليمة وقابلة للقراءة: ${body.verification.rowCount} صف.`);
      setSteps(current => ({ ...current, [`${file.branch}:${file.dataset}`]: { status: "ok", message: `اختبار القراءة سليم · ${body.verification.rowCount} صف` } }));
      await refreshFiles(month);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "فشل التحقق من النسخة."); }
  }

  const configured = branchList.filter(branch => branch.configured);
  const totalSize = files.reduce((sum, file) => sum + file.size, 0);
  return <main className="bi-page page-content sync-page" dir="rtl">
    <header className="sync-header"><p className="bi-eyebrow">قرارة 365 — ذكاء الأعمال</p><h1>مزامنة بيانات الفروع</h1>
      <p>حفظ نسخة شهرية من التقارير التي تقرأها منظومة HR من ERPNext، مع فحص سلامة الملف بعد رفعه إلى Google Drive.</p>
    </header>
    <div className="sync-scope" role="note">هذه نسخ من <strong>بيانات التقارير المحددة أدناه</strong>، وليست نسخة كاملة من قاعدة ERPNext. التقارير الحالية تواصل القراءة المباشرة من ERPNext؛ استرجاع التقارير تلقائياً من Drive خطوة منفصلة.</div>
    <div className="sync-toolbar">
      <label>شهر المزامنة <input type="month" value={month} max={tripoliDate().slice(0, 7)} disabled={busy}
        onChange={event => { setMonth(event.target.value); setSteps({}); setNotice(""); }} /></label>
      <button type="button" onClick={() => void refreshFiles(month)} disabled={loading || busy}>{loading ? "جارٍ الفحص…" : "تحديث حالة Drive"}</button>
      <button type="button" className="sync-primary" onClick={() => void syncBranches(configured)} disabled={!driveReady || busy || !configured.length}>مزامنة الفروع المهيأة</button>
      {busy && <button type="button" onClick={() => { stopRef.current = true; setNotice("سنتوقف بعد اكتمال العملية الحالية."); }}>إيقاف بعد العملية الحالية</button>}
      {oauthAvailable && <a className="sync-connect" href="/api/qararah365/google/connect">{driveMode === "oauth" ? "إعادة ربط حساب Google" : "ربط حساب Google"}</a>}
    </div>
    {driveReady === false && <p className="sync-warning" role="status">Google Drive غير مربوط بعد. {oauthAvailable ? "اضغط «ربط حساب Google» واختر الحساب المخصص لنسخ قرارة." : "يلزم إعداد OAuth لحساب Gmail الشخصي، أو حساب خدمة داخل Shared Drive."}</p>}
    {driveReady === true && <p className="sync-ready" role="status">Google Drive متصل {driveEmail ? `بحساب ${driveEmail}` : "بحساب الخدمة داخل Shared Drive"}. النسخ الظاهرة لشهر {month}: {files.length} ملف، بحجم {sizeText(totalSize)}.</p>}
    {progress && <p className="sync-progress" role="status">جارٍ مزامنة {progress}…</p>}
    {notice && <p className="sync-ready" role="status">{notice}</p>}
    {error && <p className="bi-error" role="alert">{error}</p>}
    <div className="sync-list-heading"><div><h2>الفروع والنسخ</h2><p>اختبر اتصال الفرع أو ابدأ المزامنة، وافتح التفاصيل لمتابعة التقارير والإعدادات.</p></div><span>{branchList.length} فروع</span></div>
    <div className="sync-branches">
      {branchList.map(branch => {
        const branchFiles = driveReady === true && !loading ? files.filter(file => file.branch === branch.id) : [];
        const connection = connections[branch.id];
        const expanded = Boolean(expandedBranches[branch.id]);
        const verifiedCount = syncDatasets.filter(dataset => branchFiles.some(file => file.dataset === dataset.id && file.verified)).length;
        const failedSteps = syncDatasets.filter(dataset => steps[`${branch.id}:${dataset.id}`]?.status === "error");
        const hasError = connection?.status === "error" || failedSteps.length > 0;
        const connectionText = !branch.configured ? "اتصال ERPNext غير مهيأ" : connection?.status === "ok" ? `ERPNext متصل · ${connection.responseMs} مللي ثانية` :
          connection?.status === "error" ? connection.message : connection?.status === "checking" ? "جارٍ فحص اتصال ERPNext…" : "لم يُفحص اتصال ERPNext";
        const copyText = loading ? "جارٍ التحقق من النسخ" : driveReady === null ? "حالة النسخ غير متاحة حالياً" : !driveReady ? "حالة النسخ غير متاحة: Drive غير مربوط" :
          `${verifiedCount} من ${syncDatasets.length} أنواع لها نسخة سليمة`;
        return <section className={`sync-branch ${hasError ? "has-error" : ""}`} key={branch.id} aria-label={branch.name}>
          <div className="sync-branch-head">
            <div className="sync-branch-info"><div className="sync-branch-title"><h2>{branch.name}</h2>
              <span className={`sync-branch-status ${hasError ? "error" : !branch.configured ? "warning" : connection?.status === "ok" ? "ok" : ""}`}>
                {hasError ? "يحتاج متابعة" : !branch.configured ? "غير مهيأ" : connection?.status === "ok" ? "متصل" : connection?.status === "checking" ? "جارٍ الفحص" : "لم يُفحص"}</span></div>
              <p className={connection?.status === "error" ? "sync-branch-error" : ""}>{connectionText}</p>
              <small>{copyText}</small>
              {failedSteps.length > 0 && <p className="sync-branch-error" role="status">توجد أخطاء في {failedSteps.length} من الأنواع: {failedSteps.map(dataset => dataset.label).join("، ")}. افتح التفاصيل لمعرفة السبب.</p>}
            </div>
            <div className="sync-branch-actions"><button type="button" disabled={!branch.configured || busy || connection?.status === "checking"} onClick={() => void checkConnection(branch.id)}>اختبار ERPNext</button>
              <button type="button" className="sync-primary" disabled={!branch.configured || !driveReady || busy} onClick={() => void syncBranches([branch])}>مزامنة هذا الفرع</button>
              <button type="button" className="sync-expand" aria-expanded={expanded} aria-controls={`sync-details-${branch.id}`}
                onClick={() => setExpandedBranches(current => ({ ...current, [branch.id]: !current[branch.id] }))}>
                {expanded ? "إخفاء التفاصيل" : "عرض التفاصيل"}<span className={expanded ? "is-open" : ""} aria-hidden="true">⌄</span></button></div>
          </div>
          <div id={`sync-details-${branch.id}`} hidden={!expanded} className="sync-branch-details">
            <BranchConnectionEditor key={`${branch.id}:${branch.updatedAt || branch.source}:${branch.url}:${branch.company}`}
              branch={branch} disabled={busy} onSaved={(updated, id) => {
              setBranchList(updated);
              setNotice("حُفظ ربط ERPNext. نتيجة اختبار الاتصال تظهر أعلى بطاقة الفرع.");
              void checkConnection(id);
            }} />
            {branch.configured && <><div className="sync-datasets-heading"><h3>نسخ التقارير</h3><span>الشهر المحدد: <bdi>{month}</bdi></span></div>
            <div className="sync-datasets">{syncDatasets.map(dataset => {
              const latest = branchFiles.find(file => file.dataset === dataset.id && file.verified);
              const attempt = steps[`${branch.id}:${dataset.id}`];
              return <div className="sync-dataset" key={dataset.id}><div><strong>{dataset.label}</strong>
                <small className={attempt?.status === "error" ? "sync-dataset-error" : ""}>{attempt ? attempt.message : latest ? `${dateText(latest.createdTime)} · ${latest.rowCount} صف · ${sizeText(latest.size)}` : driveReady === true && !loading ? "لا توجد نسخة سليمة لهذا الشهر" : "حالة النسخة غير متاحة حالياً"}</small></div>
                <span className={attempt?.status === "error" ? "sync-badge error" : latest || attempt?.status === "ok" ? "sync-badge ok" : "sync-badge"}>
                  {attempt?.status === "error" ? "تعذر" : latest || attempt?.status === "ok" ? "محفوظة" : driveReady === true && !loading ? "بانتظار المزامنة" : "غير متاحة"}</span>
                <div className="sync-dataset-actions">
                  <button type="button" disabled={!driveReady || busy} onClick={() => void syncBranches([branch], [dataset])}>مزامنة النوع</button>
                  {latest && <button type="button" disabled={busy} onClick={() => void verify(latest)}>اختبار القراءة</button>}
                </div>
              </div>;
            })}</div></>}
          </div>
        </section>;
      })}
    </div>
  </main>;
}

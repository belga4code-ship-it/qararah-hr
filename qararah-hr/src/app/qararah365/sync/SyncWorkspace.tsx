"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { tripoliDate } from "@/lib/qararah-exchange";
import { syncDatasets } from "@/lib/qararah-sync-datasets";
import type { ErpSyncFile } from "@/lib/google-drive-erp";
import "./sync.css";

type Branch = { id: string; name: string; configured: boolean };
type ConnectionState = { status: "checking" | "ok" | "error"; responseMs?: number; message?: string };
type StepState = { status: "ok" | "error"; message: string };
const dateText = (value: string) => value ? new Intl.DateTimeFormat("ar-LY", {
  timeZone: "Africa/Tripoli", dateStyle: "medium", timeStyle: "short",
}).format(new Date(value)) : "—";
const sizeText = (bytes: number) => bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(2)} MB`;

export default function SyncWorkspace({ branches }: { branches: Branch[] }) {
  const [month, setMonth] = useState(() => tripoliDate().slice(0, 7));
  const [driveReady, setDriveReady] = useState<boolean | null>(null);
  const [files, setFiles] = useState<ErpSyncFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [progress, setProgress] = useState("");
  const [connections, setConnections] = useState<Record<string, ConnectionState>>({});
  const [steps, setSteps] = useState<Record<string, StepState>>({});
  const stopRef = useRef(false);

  const refreshFiles = useCallback(async (selectedMonth: string) => {
    setLoading(true); setError("");
    try {
      const response = await fetch(`/api/qararah365/sync?month=${encodeURIComponent(selectedMonth)}`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "تعذر قراءة النسخ المحفوظة.");
      setDriveReady(Boolean(body.configured));
      setFiles(body.files || []);
    } catch (cause) { setDriveReady(null); setError(cause instanceof Error ? cause.message : "تعذر قراءة النسخ المحفوظة."); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { void refreshFiles(month); }, [month, refreshFiles]);
  useEffect(() => () => { stopRef.current = true; }, []);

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
    setBusy(true); setError(""); setNotice(""); setSteps({}); stopRef.current = false;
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

  async function verify(fileId: string) {
    setError(""); setNotice("");
    try {
      const response = await fetch("/api/qararah365/sync", {
        method: "POST", headers: { "content-type": "application/json", "x-qararah-action": "erp-sync" },
        body: JSON.stringify({ action: "verify", fileId }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "فشل التحقق من النسخة.");
      setNotice(`نسخة ${body.verification.branch} سليمة وقابلة للقراءة: ${body.verification.rowCount} صف.`);
      await refreshFiles(month);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "فشل التحقق من النسخة."); }
  }

  const configured = branches.filter(branch => branch.configured);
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
    </div>
    {driveReady === false && <p className="sync-warning" role="status">Google Drive غير مهيأ على سيرفر HR. الربط الحالي بحساب الخدمة يحتاج مجلداً داخل Shared Drive؛ حساب Gmail الشخصي يحتاج ربط OAuth منفصلاً. لا يبدأ أي نسخ قبل إكمال طريقة الربط المناسبة.</p>}
    {driveReady === true && <p className="sync-ready" role="status">اتصال Drive مهيأ. النسخ الظاهرة لشهر {month}: {files.length} ملف، بحجم {sizeText(totalSize)}.</p>}
    {progress && <p className="sync-progress" role="status">جارٍ مزامنة {progress}…</p>}
    {notice && <p className="sync-ready" role="status">{notice}</p>}
    {error && <p className="bi-error" role="alert">{error}</p>}
    <div className="sync-branches">
      {branches.map(branch => {
        const branchFiles = files.filter(file => file.branch === branch.id);
        const connection = connections[branch.id];
        return <section className="sync-branch" key={branch.id} aria-label={branch.name}>
          <div className="sync-branch-head"><div><h2>{branch.name}</h2>
            <p>{!branch.configured ? "مفاتيح ERPNext غير مضافة لهذا الفرع" : connection?.status === "ok" ? `ERPNext متصل · ${connection.responseMs} مللي ثانية` :
              connection?.status === "error" ? connection.message : connection?.status === "checking" ? "جارٍ فحص ERPNext…" : "لم يُفحص الاتصال الآن"}</p>
            <small>{branchFiles.filter(file => file.verified).length} نسخة سليمة خلال الشهر المحدد</small></div>
            <div className="sync-branch-actions"><button type="button" disabled={!branch.configured || busy} onClick={() => void checkConnection(branch.id)}>اختبار ERPNext</button>
              <button type="button" className="sync-primary" disabled={!branch.configured || !driveReady || busy} onClick={() => void syncBranches([branch])}>مزامنة هذا الفرع</button></div>
          </div>
          {branch.configured && <div className="sync-datasets">{syncDatasets.map(dataset => {
            const latest = branchFiles.find(file => file.dataset === dataset.id && file.verified);
            const attempt = steps[`${branch.id}:${dataset.id}`];
            return <div className="sync-dataset" key={dataset.id}><div><strong>{dataset.label}</strong>
              <small>{attempt ? attempt.message : latest ? `${dateText(latest.createdTime)} · ${latest.rowCount} صف · ${sizeText(latest.size)}` : "لا توجد نسخة سليمة لهذا الشهر"}</small></div>
              <span className={attempt?.status === "error" ? "sync-badge error" : latest || attempt?.status === "ok" ? "sync-badge ok" : "sync-badge"}>
                {attempt?.status === "error" ? "تعذر" : latest || attempt?.status === "ok" ? "محفوظة" : "بانتظار المزامنة"}</span>
              <div className="sync-dataset-actions">
                <button type="button" disabled={!driveReady || busy} onClick={() => void syncBranches([branch], [dataset])}>مزامنة النوع</button>
                {latest && <button type="button" disabled={busy} onClick={() => void verify(latest.id)}>اختبار القراءة</button>}
              </div>
            </div>;
          })}</div>}
        </section>;
      })}
    </div>
  </main>;
}

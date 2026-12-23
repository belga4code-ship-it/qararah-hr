"use client";
import { useState } from "react";
export default function CatalogUpload() {
  const [files, setFiles] = useState<File[]>([]), [log, setLog] = useState<string[]>([]), [busy, setBusy] = useState(false);
  async function upload() {
    setBusy(true); setLog([]);
    for (const file of files) {
      try {
        const form = new FormData(); form.set("file", file);
        const response = await fetch("/api/whatsapp-reports/catalog", {method: "POST", body: form});
        const data = await response.json();
        setLog(old => [...old, `${response.ok ? "تم" : "فشل"}: ${file.name}${data.error ? ` — ${data.error}` : ""}`]);
      } catch { setLog(old => [...old, `فشل: ${file.name} — تعذر الاتصال`]); }
    }
    setBusy(false);
  }
  return <><input aria-label="ملفات الكتالوج" type="file" multiple accept="application/pdf" onChange={e => setFiles(Array.from(e.target.files || []))} disabled={busy} /><button onClick={upload} disabled={busy || !files.length}>رفع الكتالوجات</button><p aria-live="polite">{busy ? "جارٍ الرفع..." : `عدد المختار: ${files.length}`}</p><ul>{log.map((line, i) => <li key={i}>{line}</li>)}</ul></>;
}

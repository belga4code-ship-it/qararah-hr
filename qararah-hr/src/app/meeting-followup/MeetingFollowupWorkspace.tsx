"use client";

import { useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import "./MeetingFollowupWorkspace.css";

export type FollowupStatus = "not_started" | "in_progress" | "complete" | "blocked";
export type MeetingFollowupTask = {
  id: string;
  task_no: number;
  title: string;
  description: string;
  responsibles: string[];
  status: FollowupStatus;
  due_date: string | null;
  completion_notes: string;
  blocker_reason: string;
  next_action: string;
  evidence: string;
  updated_by: string | null;
  updated_by_name: string | null;
  updated_at: string;
};
type Draft = Pick<MeetingFollowupTask, "status" | "due_date" | "completion_notes" | "blocker_reason" | "next_action" | "evidence"> & { responsibles: string };

const statusLabels: Record<FollowupStatus, string> = {
  not_started: "لم يبدأ",
  in_progress: "جاري التنفيذ",
  complete: "مكتمل",
  blocked: "متعطّل",
};
const statusOptions = Object.entries(statusLabels) as [FollowupStatus, string][];
const dateTime = (value: string) => new Intl.DateTimeFormat("ar-LY", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Tripoli" }).format(new Date(value));
const dateOnly = (value: string | null) => value ? new Intl.DateTimeFormat("ar-LY", { dateStyle: "medium", timeZone: "Africa/Tripoli" }).format(new Date(`${value}T12:00:00`)) : "لم يحدد بعد";
const toDraft = (task: MeetingFollowupTask): Draft => ({ status: task.status, due_date: task.due_date, responsibles: task.responsibles.join("، "), completion_notes: task.completion_notes, blocker_reason: task.blocker_reason, next_action: task.next_action, evidence: task.evidence });

function TaskCard({ task, onSaved }: { task: MeetingFollowupTask; onSaved: (task: MeetingFollowupTask) => void }) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(task));
  const [syncedAt, setSyncedAt] = useState(task.updated_at);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(false);

  if (syncedAt !== task.updated_at) {
    setSyncedAt(task.updated_at);
    setDraft(toDraft(task));
  }

  function update<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
    setMessage("");
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaving(true); setMessage(""); setError(false);
    const supabase = createClient();
    const patch = {
      status: draft.status,
      responsibles: draft.responsibles.split(/[،,]/).map((name) => name.trim()).filter(Boolean),
      due_date: draft.due_date || null,
      completion_notes: draft.completion_notes.trim(),
      blocker_reason: draft.blocker_reason.trim(),
      next_action: draft.next_action.trim(),
      evidence: draft.evidence.trim(),
    };
    const { data, error: saveError } = await supabase.from("meeting_followup_tasks")
      .update(patch).eq("id", task.id)
      .select("id,task_no,title,description,responsibles,status,due_date,completion_notes,blocker_reason,next_action,evidence,updated_by,updated_by_name,updated_at")
      .maybeSingle();
    if (saveError || !data) {
      setError(true);
      setMessage(saveError?.code === "42501" ? "حسابك لا يملك صلاحية تعديل هذه المهمة." : "تعذر حفظ التعديل. تحقق من اتصالك وحاول مرة أخرى.");
    } else {
      const updated = data as MeetingFollowupTask;
      onSaved(updated);
      setDraft(toDraft(updated));
      setMessage("تم حفظ التحديث.");
    }
    setSaving(false);
  }

  return <details className={`meeting-task-card status-${task.status}`}>
    <summary>
      <span className="meeting-task-number">{task.task_no}</span>
      <span className="meeting-task-summary"><strong>{task.title}</strong><small>{task.responsibles.length ? task.responsibles.join(" · ") : "لم يحدد المسؤول"} · الموعد: {dateOnly(task.due_date)}</small></span>
      <span className={`meeting-task-status status-pill-${task.status}`}>{statusLabels[task.status]}</span>
      <span className="meeting-task-expand" aria-hidden="true">⌄</span>
    </summary>
    <form className="meeting-task-form" onSubmit={save}>
      <p className="meeting-task-description">{task.description}</p>
      <div className="meeting-task-fields">
        <label>حالة التنفيذ<select value={draft.status} onChange={(event) => update("status", event.target.value as FollowupStatus)}>{statusOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label>المسؤولون المقترحون<input value={draft.responsibles} onChange={(event) => update("responsibles", event.target.value)} placeholder="افصل بين الأسماء بفاصلة"/></label>
        <label>موعد الإكمال<input type="date" value={draft.due_date ?? ""} onChange={(event) => update("due_date", event.target.value || null)}/></label>
        <label className="meeting-task-wide">ملاحظات الإنجاز<textarea value={draft.completion_notes} onChange={(event) => update("completion_notes", event.target.value)} rows={3} placeholder="سجل ما تم إنجازه ونتيجته…"/></label>
        {draft.status === "blocked" && <label className="meeting-task-wide meeting-blocker-field">سبب التعطّل<textarea value={draft.blocker_reason} onChange={(event) => update("blocker_reason", event.target.value)} rows={2} placeholder="ما الذي يوقف التنفيذ؟"/></label>}
        <label className="meeting-task-wide">الإجراء القادم / خطة المتابعة<textarea value={draft.next_action} onChange={(event) => update("next_action", event.target.value)} rows={2} placeholder="الإجراء، المسؤول عنه، وما الذي ننتظره…"/></label>
        <label className="meeting-task-wide">دليل التنفيذ أو رابطه<textarea value={draft.evidence} onChange={(event) => update("evidence", event.target.value)} rows={2} placeholder="رقم تقرير، رابط ملف، أو وصف الدليل…"/></label>
      </div>
      <footer className="meeting-task-footer"><span>{task.updated_by_name ? `آخر تعديل بواسطة ${task.updated_by_name} · ${dateTime(task.updated_at)}` : `أُضيفت للقائمة · ${dateTime(task.updated_at)}`}</span><div>{message && <small className={error ? "save-error" : "save-success"} role="status">{message}</small>}<button type="submit" disabled={saving}>{saving ? "جارٍ الحفظ…" : "حفظ التحديث"}</button></div></footer>
    </form>
  </details>;
}

export default function MeetingFollowupWorkspace({ tasks: initialTasks }: { tasks: MeetingFollowupTask[] }) {
  const [tasks, setTasks] = useState(initialTasks);
  const [status, setStatus] = useState("all");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const supabase = createClient();
    const channel = supabase.channel("meeting-followup-tasks")
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "meeting_followup_tasks" }, ({ new: row }) => {
        const updated = row as MeetingFollowupTask;
        setTasks((current) => current.map((task) => task.id === updated.id ? updated : task));
      })
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, []);
  const counts = useMemo(() => ({
    not_started: tasks.filter((task) => task.status === "not_started").length,
    in_progress: tasks.filter((task) => task.status === "in_progress").length,
    complete: tasks.filter((task) => task.status === "complete").length,
    blocked: tasks.filter((task) => task.status === "blocked").length,
  }), [tasks]);
  const progress = tasks.length ? Math.round(counts.complete / tasks.length * 100) : 0;
  const visible = tasks.filter((task) => {
    const matchesStatus = status === "all" || task.status === status;
    const haystack = `${task.title} ${task.description} ${task.responsibles.join(" ")}`.toLocaleLowerCase("ar");
    return matchesStatus && haystack.includes(query.trim().toLocaleLowerCase("ar"));
  });

  return <section className="meeting-followup-workspace">
    <header className="meeting-followup-hero"><div><span>الإدارة الرئيسية مصراتة · متابعة مخرجات اجتماع الخميس</span><h1>متابعة الاجتماعات</h1><p>قائمة مهام الاجتماع ومسؤولياتها ومواعيدها، مع تحديث الإنجاز والعوائق والإجراء القادم من حسابات الإدارة الرئيسية.</p></div><div className="meeting-progress-card"><small>نسبة الإنجاز العامة</small><strong>{progress}<small>٪</small></strong><span>{counts.complete} من {tasks.length} مهام مكتملة</span><div className="meeting-progress-track"><i style={{ width: `${progress}%` }}/></div></div></header>
    <div className="meeting-followup-stats"><article className="stat-total"><small>إجمالي المهام</small><strong>{tasks.length}</strong></article><article className="stat-start"><small>لم يبدأ</small><strong>{counts.not_started}</strong></article><article className="stat-progress"><small>جاري التنفيذ</small><strong>{counts.in_progress}</strong></article><article className="stat-done"><small>مكتمل</small><strong>{counts.complete}</strong></article><article className="stat-blocked"><small>متعطّل</small><strong>{counts.blocked}</strong></article></div>
    <section className="meeting-followup-list-panel"><header><div><h2>مهام الاجتماع ({visible.length})</h2><p>المواعيد غير محددة بعد؛ أضف الموعد عند الاتفاق عليه. غيّر المسؤول أو الحالة من تفاصيل المهمة.</p></div></header><div className="meeting-followup-filters"><label>بحث بالمهمة أو المسؤول<input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="ابحث عن مهمة أو اسم مسؤول…"/></label><label>تصفية الحالة<select value={status} onChange={(event) => setStatus(event.target.value)}><option value="all">كل الحالات ({tasks.length})</option>{statusOptions.map(([value, label]) => <option key={value} value={value}>{label} ({counts[value]})</option>)}</select></label></div>
      <div className="meeting-followup-cards">{visible.map((task) => <TaskCard key={task.id} task={task} onSaved={(saved) => setTasks((current) => current.map((item) => item.id === saved.id ? saved : item))}/>)}{!visible.length && <p className="meeting-empty">لا توجد مهام تطابق البحث والتصفية.</p>}</div>
    </section>
  </section>;
}

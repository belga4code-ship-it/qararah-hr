import { redirect } from "next/navigation";
import { connection } from "next/server";
import EmployeeWorkspace from "@/components/EmployeeWorkspace";
import { createClient } from "@/lib/supabase/server";
import { loadAccessProfile } from "@/lib/supabase/profile";
import MeetingFollowupWorkspace, { type MeetingFollowupTask } from "./MeetingFollowupWorkspace";

export const instant = false;

export default async function MeetingFollowupPage() {
  await connection();
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: profile } = await loadAccessProfile<{
    full_name: string | null;
    role: string;
    branch_id: string | null;
    employee_id: string | null;
  }>(supabase, user.id,
    "full_name,role,user_roles,additional_permissions,branch_id,employee_id",
    "full_name,role,branch_id,employee_id");
  if (!profile) redirect("/setup-required");

  const { data: canView, error: accessError } = await supabase.rpc("is_meeting_followup_user");
  if (!accessError && canView !== true) redirect("/");

  const { data, error } = accessError
    ? { data: null, error: accessError }
    : await supabase.from("meeting_followup_tasks")
      .select("id,task_no,title,description,responsibles,status,due_date,completion_notes,blocker_reason,next_action,evidence,updated_by,updated_by_name,updated_at")
      .order("task_no");

  const roleLabel = profile.role === "admin" ? "مدير النظام" : profile.role === "hr" ? "مدير الموارد البشرية" : profile.role === "branch_manager" ? "مدير الفرع" : profile.role === "auditor" ? "مراجع الحسابات" : "الإدارة الرئيسية مصراتة";
  const errorMessage = error
    ? /is_meeting_followup_user|meeting_followup_tasks|schema cache/i.test(error.message)
      ? "تحتاج صفحة متابعة الاجتماعات إلى تطبيق ترحيل قاعدة البيانات قبل الاستخدام."
      : "تعذر تحميل المهام. حاول تحديث الصفحة، وإذا استمرت المشكلة راجع صلاحية قاعدة البيانات."
    : null;

  return <EmployeeWorkspace userName={profile.full_name || user.email || "مستخدم النظام"} email={user.email ?? ""} roleLabel={roleLabel} breadcrumb="متابعة الاجتماعات" initialAccessProfile={profile}>
    <main className="employee-app-page meeting-followup-page" dir="rtl">
      {errorMessage
        ? <section className="meeting-followup-unavailable"><h1>متابعة الاجتماعات</h1><p>{errorMessage}</p></section>
        : <MeetingFollowupWorkspace tasks={(data ?? []) as MeetingFollowupTask[]} />}
    </main>
  </EmployeeWorkspace>;
}

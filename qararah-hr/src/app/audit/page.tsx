import { redirect } from "next/navigation";
import EmployeeWorkspace from "@/components/EmployeeWorkspace";
import { createClient } from "@/lib/supabase/server";
import { loadAccessProfile } from "@/lib/supabase/profile";
import AuditLog, { type AuditRow } from "./AuditLog";

export const instant = false;

export default async function AuditPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { data: profile } = await loadAccessProfile<{ full_name: string | null; role: string; user_roles?: string[] | null; additional_permissions?: string[] | null }>(supabase, user.id, "full_name,role,user_roles,additional_permissions", "full_name,role");
  if (!profile) redirect("/setup-required");
  const roles = [...new Set([profile.role, ...((profile.user_roles as string[] | null) ?? [])])];
  const canViewAudit = roles.some((role) => ["admin", "hr"].includes(role)) || ((profile.additional_permissions as string[] | null) ?? []).includes("audit.view");
  if (!canViewAudit) redirect("/");

  const { data, error } = await supabase.from("audit_log").select("id,entity_table,entity_id,employee_id,branch_id,action,changed_fields,old_data,new_data,created_at,actor:profiles!audit_log_actor_id_fkey(full_name),employee:employees!audit_log_employee_id_fkey(employee_number,full_name,first_name,last_name),branch:branches!audit_log_branch_id_fkey(name)").order("created_at", { ascending: false }).order("id", { ascending: false }).range(0, 99);
  if (error) throw error;
  const rows = (data ?? []) as unknown as AuditRow[];
  const roleLabel = roles.includes("admin") ? "مدير النظام" : roles.includes("hr") ? "مدير الموارد البشرية" : "مستخدم بصلاحية التدقيق";

  return <EmployeeWorkspace userName={profile.full_name || user.email || "مستخدم النظام"} email={user.email ?? ""} roleLabel={roleLabel} breadcrumb="سجل التدقيق" initialAccessProfile={profile}><main className="audit-page page-content" dir="rtl"><section className="audit-welcome"><div><p className="eyebrow">متابعة التغييرات</p><h1>سجل التدقيق</h1><p className="welcome-copy">من عدّل بيانات الموظفين والحضور والطلبات والتقييمات، ومتى تم التعديل.</p></div><span className="audit-count">آخر {rows.length} حركة محملة</span></section><AuditLog rows={rows} initialHasMore={rows.length === 100} /></main></EmployeeWorkspace>;
}

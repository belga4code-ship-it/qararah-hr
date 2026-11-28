import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { loadAccessProfile } from "@/lib/supabase/profile";
import EmployeeWorkspace from "@/components/EmployeeWorkspace";
import NewEmployeeForm from "../NewEmployeeForm";

export const instant = false;

export default async function NewEmployeePage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { data: profile } = await loadAccessProfile<{ id: string; role: string; full_name: string | null }>(supabase, user.id, "id,role,user_roles,full_name,additional_permissions", "id,role,full_name");
  if (!profile) redirect("/setup-required");
  const roles = [...new Set([profile.role, ...((profile.user_roles as string[] | null) ?? [])])];
  if (!roles.some((role) => ["admin", "hr"].includes(role))) redirect("/employees");

  const [{ data: branches }, { data: departments }, { data: jobTitles }] = await Promise.all([
    supabase.from("branches").select("id,name").eq("is_active", true).order("name"),
    supabase.from("departments").select("id,name").order("name"),
    supabase.from("job_titles").select("id,name,department_id").order("name"),
  ]);
  const roleLabel = roles.includes("admin") ? "مدير النظام" : "مدير الموارد البشرية";
  return <EmployeeWorkspace userName={profile.full_name || user.email || "مستخدم النظام"} email={user.email ?? ""} roleLabel={roleLabel} breadcrumb="إضافة موظف" initialAccessProfile={profile}>
    <NewEmployeeForm branches={branches ?? []} departments={departments ?? []} jobTitles={jobTitles ?? []} />
  </EmployeeWorkspace>;
}

import { redirect } from "next/navigation";
import { connection } from "next/server";
import EmployeeWorkspace from "@/components/EmployeeWorkspace";
import { loadAccessProfile } from "@/lib/supabase/profile";
import { createClient } from "@/lib/supabase/server";
import CollectionsWorkspace, { type CollectionAccount, type CollectionFollowup, type CollectionEmployee, type CollectionBranch } from "./CollectionsWorkspace";
import "./collections.css";

export const instant = false;

export default async function CollectionsPage() {
  await connection();
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { data: profile } = await loadAccessProfile<{
    full_name: string | null; role: string; branch_id: string | null; employee_id: string | null;
    user_roles?: string[] | null; additional_permissions?: string[] | null;
  }>(supabase, user.id, "full_name,role,branch_id,employee_id,user_roles,additional_permissions", "full_name,role,branch_id,employee_id");
  if (!profile) redirect("/setup-required");
  const roles = [...new Set([profile.role, ...((profile.user_roles as string[] | null) ?? [])])];
  const permissions = (profile.additional_permissions as string[] | null) ?? [];
  const isHR = roles.some((role) => role === "admin" || role === "hr");
  const isBranchManager = roles.includes("branch_manager");
  const canManage = isHR || isBranchManager || roles.includes("accountant") || permissions.includes("collections.manage");
  const canView = canManage || permissions.includes("collections.view") || Boolean(profile.employee_id);
  if (!canView) redirect("/");

  const [{ data: branchRows, error: branchError }, { data: employeesData, error: employeeError }, { data: accountData, error: accountError }] = await Promise.all([
    isHR ? supabase.from("branches").select("id,name").eq("is_active", true).order("name")
      : profile.branch_id ? supabase.from("branches").select("id,name").eq("id", profile.branch_id).limit(1) : Promise.resolve({ data: [], error: null }),
    canManage ? supabase.from("employees").select("id,employee_number,full_name,first_name,last_name,branch_id,branch:branches(name)").eq("status", "active").order("employee_number")
      : Promise.resolve({ data: [], error: null }),
    supabase.from("customer_collection_accounts").select("id,branch_id,erp_customer_code,customer_name,outstanding_amount,as_of_date,due_date,assigned_employee_id,status,next_follow_up_at,next_action,source_file_name,source_drive_file_id,updated_at,branch:branches(name),employee:employees!customer_collection_accounts_assigned_employee_id_fkey(id,employee_number,full_name,first_name,last_name)").order("due_date", { ascending: true, nullsFirst: false }),
  ]);
  const accounts = (accountData ?? []) as unknown as CollectionAccount[];
  const accountIds = accounts.map((account) => account.id);
  const followups: CollectionFollowup[] = [];
  if (accountIds.length) {
    for (let offset = 0; offset < accountIds.length; offset += 200) {
      const { data, error } = await supabase.from("customer_collection_followups")
        .select("id,account_id,contacted_at,contact_method,outcome,details,amount_collected,next_follow_up_at,next_action,created_by,creator:profiles!customer_collection_followups_created_by_fkey(full_name)")
        .in("account_id", accountIds.slice(offset, offset + 200)).order("contacted_at", { ascending: false });
      if (error) throw error;
      followups.push(...((data ?? []) as unknown as CollectionFollowup[]));
    }
  }
  const branchErrorMessage = branchError?.message ?? employeeError?.message ?? accountError?.message ?? null;
  const migrationMissing = Boolean(branchErrorMessage && /customer_collection|schema cache/i.test(branchErrorMessage));
  const branches = (branchRows ?? []) as CollectionBranch[];
  const employees = (employeesData ?? []).map((item) => ({
    id: item.id,
    employee_number: item.employee_number,
    full_name: item.full_name || [item.first_name, item.last_name].filter(Boolean).join(" "),
    branch_id: item.branch_id,
    branch_name: (item.branch as unknown as { name: string } | null)?.name ?? "",
  })) as CollectionEmployee[];
  const roleLabel = roles.includes("admin") ? "مدير النظام" : roles.includes("hr") ? "مدير الموارد البشرية" : isBranchManager ? "مدير الفرع" : roles.includes("accountant") ? "محاسب" : "موظف مبيعات";

  return <EmployeeWorkspace userName={profile.full_name || user.email || "مستخدم النظام"} email={user.email ?? ""} roleLabel={roleLabel} breadcrumb="متابعة المديونيات" initialAccessProfile={profile}>
    <main className="collections-page page-content" dir="rtl">
      {migrationMissing
        ? <section className="collections-unavailable"><h1>متابعة مديونيات الزبائن</h1><p>تحتاج هذه الصفحة إلى تطبيق ترحيل متابعة المديونيات في قاعدة البيانات أولًا.</p></section>
        : branchErrorMessage
          ? <section className="collections-unavailable"><h1>متابعة مديونيات الزبائن</h1><p>تعذر تحميل بيانات المتابعة. راجع صلاحية الوصول أو حاول مرة أخرى.</p></section>
          : <CollectionsWorkspace accounts={accounts} followups={followups} employees={employees} branches={branches} canManage={canManage} userId={user.id} branchId={profile.branch_id}/ >}
    </main>
  </EmployeeWorkspace>;
}

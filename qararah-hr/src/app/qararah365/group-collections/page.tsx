import { connection } from "next/server";
import { redirect } from "next/navigation";
import EmployeeWorkspace from "@/components/EmployeeWorkspace";
import { canViewQararahReports } from "@/lib/qararah-report-access";
import { salesConnections } from "@/lib/erpnext-sales";
import { createClient } from "@/lib/supabase/server";
import GroupCollectionsWorkspace from "./GroupCollectionsWorkspace";
import "../sales.css";
import "./group-collections.css";

export const instant = false;

export default async function GroupCollectionsPage() {
  await connection();
  if (!await canViewQararahReports()) redirect("/");
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  return <EmployeeWorkspace userName={user?.email || "مستخدم النظام"} email={user?.email || ""}
    roleLabel="" breadcrumb="مديونية وتحصيل مجموعات العملاء">
    <GroupCollectionsWorkspace branches={await salesConnections()} />
  </EmployeeWorkspace>;
}

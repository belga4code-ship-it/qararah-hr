import { connection } from "next/server";
import { redirect } from "next/navigation";
import EmployeeWorkspace from "@/components/EmployeeWorkspace";
import { canManageSalesDrive } from "@/lib/sales-drive-access";
import { salesConnections } from "@/lib/erpnext-sales";
import { createClient } from "@/lib/supabase/server";
import DebtWorkspace from "./DebtWorkspace";
import "../sales.css";

export const instant = false;

export default async function DebtsPage() {
  await connection();
  if (!await canManageSalesDrive()) redirect("/login");
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  return <EmployeeWorkspace userName={user?.email || "مستخدم النظام"} email={user?.email || ""} roleLabel="" breadcrumb="متابعة المديونيات">
    <DebtWorkspace branches={salesConnections()} />
  </EmployeeWorkspace>;
}

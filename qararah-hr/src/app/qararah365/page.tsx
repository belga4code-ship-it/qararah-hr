import { connection } from "next/server";
import { redirect } from "next/navigation";
import EmployeeWorkspace from "@/components/EmployeeWorkspace";
import { canViewQararahReports } from "@/lib/qararah-report-access";
import { salesConnections } from "@/lib/erpnext-sales";
import { createClient } from "@/lib/supabase/server";
import SalesWorkspace from "./SalesWorkspace";
import "./sales.css";

export const instant = false;

export default async function Qararah365Page() {
  await connection();
  if (!await canViewQararahReports()) redirect("/");
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  return <EmployeeWorkspace userName={user?.user_metadata?.full_name || user?.email || "مستخدم النظام"} email={user?.email || ""} roleLabel="" breadcrumb="تحليل المبيعات">
    <SalesWorkspace connections={await salesConnections()} />
  </EmployeeWorkspace>;
}

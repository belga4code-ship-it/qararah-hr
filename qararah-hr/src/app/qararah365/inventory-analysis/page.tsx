import { connection } from "next/server";
import { redirect } from "next/navigation";
import EmployeeWorkspace from "@/components/EmployeeWorkspace";
import { canViewQararahReports } from "@/lib/qararah-report-access";
import { salesConnections } from "@/lib/erpnext-sales";
import { createClient } from "@/lib/supabase/server";
import InventoryAnalysisWorkspace from "./InventoryAnalysisWorkspace";
import "../sales.css";
import "./inventory-analysis.css";

export const instant = false;

export default async function InventoryAnalysisPage() {
  await connection();
  if (!await canViewQararahReports()) redirect("/");
  const { data: { user } } = await (await createClient()).auth.getUser();
  return <EmployeeWorkspace userName={user?.email || "مستخدم النظام"} email={user?.email || ""}
    roleLabel="" breadcrumb="تحليل المخزون والتوصيات">
    <InventoryAnalysisWorkspace branches={await salesConnections()} />
  </EmployeeWorkspace>;
}

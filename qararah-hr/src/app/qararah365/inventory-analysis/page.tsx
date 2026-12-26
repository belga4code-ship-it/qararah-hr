import { connection } from "next/server";
import { redirect } from "next/navigation";
import EmployeeWorkspace from "@/components/EmployeeWorkspace";
import { qararahReportReader } from "@/lib/qararah-report-access";
import { salesConnections } from "@/lib/erpnext-sales";
import InventoryAnalysisWorkspace from "./InventoryAnalysisWorkspace";
import "../sales.css";
import "./inventory-analysis.css";

export const instant = false;

export default async function InventoryAnalysisPage() {
  await connection();
  const access = await qararahReportReader();
  if (!access) redirect("/");
  const { user } = access;
  return <EmployeeWorkspace userName={user?.email || "مستخدم النظام"} email={user?.email || ""}
    roleLabel="" breadcrumb="تحليل المخزون والتوصيات">
    <InventoryAnalysisWorkspace canManage={access.canManage} branches={await salesConnections()} />
  </EmployeeWorkspace>;
}

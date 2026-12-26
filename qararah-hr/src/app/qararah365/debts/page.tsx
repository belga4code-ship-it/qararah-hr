import { connection } from "next/server";
import { redirect } from "next/navigation";
import EmployeeWorkspace from "@/components/EmployeeWorkspace";
import { qararahReportReader } from "@/lib/qararah-report-access";
import { salesConnections } from "@/lib/erpnext-sales";
import DebtWorkspace from "./DebtWorkspace";
import "../sales.css";

export const instant = false;

export default async function DebtsPage() {
  await connection();
  const access = await qararahReportReader();
  if (!access) redirect("/");
  const { user } = access;
  return <EmployeeWorkspace userName={user?.email || "مستخدم النظام"} email={user?.email || ""} roleLabel="" breadcrumb="متابعة المديونيات">
    <DebtWorkspace canManage={access.canManage} branches={await salesConnections()} />
  </EmployeeWorkspace>;
}

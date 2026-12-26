import { connection } from "next/server";
import { redirect } from "next/navigation";
import EmployeeWorkspace from "@/components/EmployeeWorkspace";
import { qararahReportReader } from "@/lib/qararah-report-access";
import { salesConnections } from "@/lib/erpnext-sales";
import ProfitWorkspace from "./ProfitWorkspace";
import "../sales.css";

export const instant = false;

export default async function ProfitPage() {
  await connection();
  const access = await qararahReportReader();
  if (!access) redirect("/");
  return <EmployeeWorkspace userName={access.user.email || "مستخدم النظام"} email={access.user.email || ""}
    roleLabel="" breadcrumb="تحليل الربحية">
    <ProfitWorkspace branches={await salesConnections()} />
  </EmployeeWorkspace>;
}

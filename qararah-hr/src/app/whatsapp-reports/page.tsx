import { connection } from "next/server";
import { redirect } from "next/navigation";
import EmployeeWorkspace from "@/components/EmployeeWorkspace";
import { qararahReportUser } from "@/lib/qararah-report-access";
import WhatsAppReportsWorkspace from "./workspace";
import "./workspace.css";

export const instant = false;

export default async function Page() {
  await connection();
  const access = await qararahReportUser();
  if (!access) redirect("/");
  return <EmployeeWorkspace userName={access.user.email || "مستخدم النظام"} email={access.user.email || ""}
    roleLabel="" breadcrumb="قرارة للتقارير الإدارية"><WhatsAppReportsWorkspace /></EmployeeWorkspace>;
}

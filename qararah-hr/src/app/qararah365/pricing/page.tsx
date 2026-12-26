import { connection } from "next/server";
import { redirect } from "next/navigation";
import EmployeeWorkspace from "@/components/EmployeeWorkspace";
import { qararahReportReader } from "@/lib/qararah-report-access";
import { salesConnections } from "@/lib/erpnext-sales";
import PricingWorkspace from "./PricingWorkspace";
import "../sales.css";
import "./pricing.css";

export const instant = false;

export default async function PricingPage() {
  await connection();
  const access = await qararahReportReader();
  if (!access) redirect("/");
  return <EmployeeWorkspace userName={access.user.email || "مستخدم النظام"} email={access.user.email || ""}
    roleLabel="" breadcrumb="محاكاة التسعير">
    <PricingWorkspace canManage={access.canManage} branches={await salesConnections()} />
  </EmployeeWorkspace>;
}

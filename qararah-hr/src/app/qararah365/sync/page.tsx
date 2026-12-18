import { connection } from "next/server";
import { redirect } from "next/navigation";
import EmployeeWorkspace from "@/components/EmployeeWorkspace";
import { qararahReportUser } from "@/lib/qararah-report-access";
import { salesConnections } from "@/lib/erpnext-sales";
import { googleOauthConfigured } from "@/lib/google-drive-oauth";
import SyncWorkspace from "./SyncWorkspace";
import "../sales.css";

export const instant = false;

export default async function SyncPage() {
  await connection();
  const access = await qararahReportUser();
  if (!access) redirect("/");
  return <EmployeeWorkspace userName={access.user.email || "مستخدم النظام"} email={access.user.email || ""}
    roleLabel="" breadcrumb="مزامنة الفروع">
    <SyncWorkspace branches={await salesConnections()} oauthAvailable={googleOauthConfigured()} />
  </EmployeeWorkspace>;
}

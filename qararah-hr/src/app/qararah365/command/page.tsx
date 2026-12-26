import { connection } from "next/server";
import { redirect } from "next/navigation";
import EmployeeWorkspace from "@/components/EmployeeWorkspace";
import { qararahReportReader } from "@/lib/qararah-report-access";
import { salesConnections } from "@/lib/erpnext-sales";
import { tripoliDate } from "@/lib/qararah-exchange";
import Dashboard from "./Dashboard";
import "./command.css";

export const instant = false;
export default async function CommandPage() {
  await connection();
  const access = await qararahReportReader();
  if (!access) redirect("/");
  const email = access.user.email || "";
  const branches = (await salesConnections()).map(({ id, name, configured }) => ({ id, name, configured }));
  return (
    <EmployeeWorkspace
      userName={access.user.user_metadata?.full_name || email}
      email={email}
      roleLabel=""
      breadcrumb="مركز قيادة المبيعات"
    >
      <Dashboard userId={access.user.id} today={tripoliDate()} branches={branches} />
    </EmployeeWorkspace>
  );
}

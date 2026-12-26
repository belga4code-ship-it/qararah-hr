import { connection } from "next/server";
import { redirect } from "next/navigation";
import EmployeeWorkspace from "@/components/EmployeeWorkspace";
import { qararahReportReader } from "@/lib/qararah-report-access";
import { salesConnections } from "@/lib/erpnext-sales";
import { tripoliDate } from "@/lib/qararah-exchange";
import Dashboard from "./Dashboard";
import "../command/command.css";
import "./reps.css";

export const instant = false;
export default async function RepPage() {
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
      breadcrumb="أداء مندوبي المبيعات"
    >
      <Dashboard userId={access.user.id} today={tripoliDate()} branches={branches} />
    </EmployeeWorkspace>
  );
}

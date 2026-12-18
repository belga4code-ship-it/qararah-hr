import { connection } from "next/server";
import { redirect } from "next/navigation";
import EmployeeWorkspace from "@/components/EmployeeWorkspace";
import { canViewQararahReports } from "@/lib/qararah-report-access";
import { salesConnections } from "@/lib/erpnext-sales";
import { createClient } from "@/lib/supabase/server";
import StockWorkspace from "./StockWorkspace";
import "../sales.css";
import "./stock.css";

export const instant = false;

export default async function StockPage() {
  await connection();
  if (!await canViewQararahReports()) redirect("/");
  const { data: { user } } = await (await createClient()).auth.getUser();
  return <EmployeeWorkspace userName={user?.email || "مستخدم النظام"} email={user?.email || ""} roleLabel="" breadcrumb="إدارة المخزون">
    <StockWorkspace branches={await salesConnections()} />
  </EmployeeWorkspace>;
}

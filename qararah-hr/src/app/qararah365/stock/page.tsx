import { connection } from "next/server";
import { redirect } from "next/navigation";
import EmployeeWorkspace from "@/components/EmployeeWorkspace";
import { qararahStockReader } from "@/lib/qararah-report-access";
import { salesConnections } from "@/lib/erpnext-sales";
import StockWorkspace from "./StockWorkspace";
import "../sales.css";
import "./stock.css";

export const instant = false;

export default async function StockPage() {
  await connection();
  const access = await qararahStockReader();
  if (!access) redirect("/");
  const { user } = access;
  return <EmployeeWorkspace userName={user?.email || "مستخدم النظام"} email={user?.email || ""} roleLabel="" breadcrumb="إدارة المخزون">
    <StockWorkspace branches={(await salesConnections()).map(({ id, name, configured }) => ({ id, name, configured }))} />
  </EmployeeWorkspace>;
}

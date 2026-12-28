import { connection } from "next/server";
import { redirect } from "next/navigation";
import EmployeeWorkspace from "@/components/EmployeeWorkspace";
import { qararahReportReader } from "@/lib/qararah-report-access";
import { salesConnections } from "@/lib/erpnext-sales";
import { createClient } from "@/lib/supabase/server";
import GroupCollectionsWorkspace from "./GroupCollectionsWorkspace";
import "../sales.css";
import "./group-collections.css";

export const instant = false;

export default async function GroupCollectionsPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  await connection();
  if (!await qararahReportReader()) redirect("/");
  const byCustomer = (await searchParams).view === "customers";
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  return <EmployeeWorkspace userName={user?.email || "مستخدم النظام"} email={user?.email || ""}
    roleLabel="" breadcrumb={byCustomer ? "كشف مديونية الزبائن السنوي" : "مديونية وتحصيل مجموعات العملاء"}>
    <GroupCollectionsWorkspace key={String(byCustomer)} byCustomer={byCustomer} branches={await salesConnections()} />
  </EmployeeWorkspace>;
}

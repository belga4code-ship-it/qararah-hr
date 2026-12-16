import "server-only";
import { qararahReportUser } from "@/lib/qararah-report-access";

export async function financeUser() {
  return qararahReportUser();
}

import { redirect } from "next/navigation";
import { canViewQararahReports } from "@/lib/qararah-report-access";
import CatalogUpload from "./upload";
export const instant = false;
export default async function CatalogPage() {
  if (!await canViewQararahReports()) redirect("/");
  return <main dir="rtl" style={{padding: 32, fontFamily: "sans-serif"}}><h1>رفع كتالوجات واتساب</h1><p>اختر ملفات PDF المُصدّرة من منظومة الكتالوج. ستُرفع إلى مجلد خاص بالبـوت في Google Drive.</p><CatalogUpload /></main>;
}

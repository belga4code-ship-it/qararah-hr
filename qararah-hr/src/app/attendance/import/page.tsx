import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import EmployeeWorkspace from "@/components/EmployeeWorkspace";
import { createClient } from "@/lib/supabase/server";
import AttendanceImport from "./AttendanceImport";

export const instant = false;

export default async function AttendanceImportPage() {
  await connection();
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { data: profile } = await supabase.from("profiles").select("full_name,role").eq("id", user.id).maybeSingle();
  if (!profile) redirect("/setup-required");
  if (!(profile.role === "admin" || profile.role === "hr")) redirect("/attendance");

  const userName = profile.full_name || user.email || "مستخدم النظام";
  const roleLabel = profile.role === "admin" ? "مدير النظام" : profile.role === "hr" ? "مدير الموارد البشرية" : "مدير الفرع";

  return (
    <EmployeeWorkspace userName={userName} email={user.email ?? ""} roleLabel={roleLabel} breadcrumb="استيراد الحضور" initialAccessProfile={{ role: profile.role }}>
      <main className="attendance-page attendance-import-page page-content" dir="rtl">
        <section className="attendance-welcome">
          <div><p className="eyebrow">إضافة سجلات الدوام</p><h1>استيراد الحضور والانصراف</h1><p className="welcome-copy">ارفع تقارير ZKT لعدة فروع دفعة واحدة، وطابق أكواد البصمة وراجع السجلات قبل حفظها.</p></div>
          <Link className="secondary-button" href="/attendance">العودة إلى الحضور والانصراف</Link>
        </section>

        <div className="attendance-import-layout">
          <section className="panel attendance-upload-panel">
            <div className="attendance-panel-heading"><div><h2>ملفات الحضور</h2><p>اختر ملفًا واحدًا أو عدة ملفات .xlsx مُصدّرة من أجهزة ZKT، مثل ملفات الفروع الستة. تتم قراءة أول ورقة في كل ملف.</p></div><span className="attendance-step">الخطوة 1 من 3</span></div>
            <AttendanceImport />
          </section>
          <aside className="panel attendance-guide-panel">
            <span className="attendance-guide-icon">ⓘ</span><h2>قبل رفع الملف</h2>
            <ul><li>يمكن تحديد 12 ملفًا كحد أقصى، بامتداد .xlsx، وكل ملف بحجم أقصى 25 ميجابايت.</li><li>تتم مطابقة رقم الموظف مع كود البصمة المسجل في ملف الموظف، وتُجمع المعاينة من كل الملفات.</li><li>تظهر الملفات التي بها أكواد غير مطابقة أو سجلات مكررة قبل الحفظ.</li><li>إذا وُجدت سجلات لنفس الموظف والتاريخ، يلزم تأكيد تحديثها صراحةً.</li></ul>
            <div className="attendance-guide-note">تُنشأ بيانات تتبع لكل ملف وفرع، وتُقسّم سجلات الحضور حسب فروع الموظفين مع حفظ صف المصدر.</div>
          </aside>
        </div>
      </main>
    </EmployeeWorkspace>
  );
}

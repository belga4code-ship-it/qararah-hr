"use client";

import Link from "next/link";
import { useMemo, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

type Branch = { id: string; name: string };
type Department = { id: string; name: string };
type JobTitle = { id: string; name: string; department_id: string | null };

export default function NewEmployeeForm({ branches, departments, jobTitles }: { branches: Branch[]; departments: Department[]; jobTitles: JobTitle[] }) {
  const router = useRouter();
  const [employeeNumber, setEmployeeNumber] = useState("");
  const [fullName, setFullName] = useState("");
  const [branchId, setBranchId] = useState("");
  const [departmentId, setDepartmentId] = useState("");
  const [jobTitleId, setJobTitleId] = useState("");
  const [hiredOn, setHiredOn] = useState("");
  const [biometricCode, setBiometricCode] = useState("");
  const [attendanceRequired, setAttendanceRequired] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const visibleTitles = useMemo(() => jobTitles.filter((title) => !title.department_id || title.department_id === departmentId), [jobTitles, departmentId]);

  async function createEmployee(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage("");
    if (!employeeNumber.trim() || !fullName.trim() || !branchId) {
      setErrorMessage("الكود الوظيفي والاسم والفرع حقول مطلوبة.");
      return;
    }
    setBusy(true);
    const supabase = createClient();
    const { data, error } = await supabase.from("employees").insert({
      employee_number: employeeNumber.trim(),
      first_name: fullName.trim(),
      last_name: null,
      full_name: fullName.trim(),
      branch_id: branchId,
      department_id: departmentId || null,
      job_title_id: jobTitleId || null,
      hired_on: hiredOn || null,
      zkt_user_id: biometricCode.trim() || null,
      attendance_required: attendanceRequired,
      status: "active",
    }).select("id").single();
    setBusy(false);
    if (error) {
      setErrorMessage(error.code === "23505" ? "الكود الوظيفي مستخدم لموظف آخر." : `تعذر إضافة الموظف: ${error.message}`);
      return;
    }
    router.push(`/employees/${data.id}`);
    router.refresh();
  }

  return <div className="employees-page"><div className="page-content employee-detail-content">
    <header className="employee-detail-top"><div><p className="eyebrow">إدارة ملفات العاملين</p><h1>إضافة موظف</h1><p className="welcome-copy">أدخل البيانات الأساسية، ويمكنك إكمال بقية الملف والصلاحيات بعد الحفظ.</p></div><Link href="/employees" className="secondary-button">العودة إلى الموظفين</Link></header>
    <form className="employee-editor new-employee-form" onSubmit={createEmployee}>
      <section className="panel employee-form-section"><div className="panel-heading"><div><h2>البيانات الوظيفية</h2><p>الحقول التي بجانبها نجمة مطلوبة.</p></div></div>
        <div className="employee-fields-grid">
          <label className="employee-field"><span>الكود الوظيفي *</span><input required dir="ltr" value={employeeNumber} onChange={(event) => setEmployeeNumber(event.target.value)} autoComplete="off" /></label>
          <label className="employee-field"><span>اسم الموظف *</span><input required value={fullName} onChange={(event) => setFullName(event.target.value)} autoComplete="name" /></label>
          <label className="employee-field"><span>الفرع *</span><select required value={branchId} onChange={(event) => setBranchId(event.target.value)}><option value="">اختر الفرع</option>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></label>
          <label className="employee-field"><span>القسم</span><select value={departmentId} onChange={(event) => { setDepartmentId(event.target.value); setJobTitleId(""); }}><option value="">اختر القسم</option>{departments.map((department) => <option key={department.id} value={department.id}>{department.name}</option>)}</select></label>
          <label className="employee-field"><span>الصفة الوظيفية</span><select value={jobTitleId} onChange={(event) => setJobTitleId(event.target.value)}><option value="">اختر الصفة</option>{visibleTitles.map((title) => <option key={title.id} value={title.id}>{title.name}</option>)}</select></label>
          <label className="employee-field"><span>تاريخ التعيين</span><input type="date" value={hiredOn} onChange={(event) => setHiredOn(event.target.value)} /></label>
          <label className="employee-field"><span>كود البصمة</span><input dir="ltr" value={biometricCode} onChange={(event) => setBiometricCode(event.target.value)} /></label>
          <label className="employee-field employee-attendance-field"><span>هل يلزم الموظف تسجيل الحضور والانصراف؟</span><div className="employee-attendance-choice"><input type="checkbox" checked={attendanceRequired} onChange={(event) => setAttendanceRequired(event.target.checked)} /><strong>{attendanceRequired ? "نعم، مطلوب منه البصمة" : "لا، غير ملزم بالبصمة"}</strong></div></label>
        </div>
      </section>
      {branches.length === 0 && <p className="employee-save-message error">لا توجد فروع نشطة للاختيار. أضف فرعًا قبل تسجيل الموظف.</p>}
      {errorMessage && <p className="employee-save-message error" role="alert">{errorMessage}</p>}
      <div className="employee-save-row"><button className="primary-button employee-save-button" type="submit" disabled={busy || branches.length === 0}>{busy ? "جارٍ إضافة الموظف…" : "حفظ وإضافة الموظف"}</button><Link href="/employees" className="secondary-button">إلغاء</Link></div>
    </form>
  </div></div>;
}

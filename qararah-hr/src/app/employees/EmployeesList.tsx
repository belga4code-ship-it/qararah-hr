"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { toWesternDigits } from "@/lib/digits";

export type EmployeeListRow = {
  id: string;
  employee_number: string;
  first_name: string;
  last_name: string | null;
  full_name: string | null;
  zkt_user_id: string | null;
  attendance_required: boolean;
  status: string;
  branch: { name: string } | null;
  department: { name: string } | null;
  job_title: { name: string } | null;
};

const statusLabels: Record<string, string> = { active: "نشط", on_leave: "في إجازة", suspended: "موقوف", terminated: "منتهي الخدمة", needs_review: "يحتاج مراجعة" };
function missingProfileData(employee: EmployeeListRow) {
  return [
    !employee.branch?.name ? "الفرع" : null,
    !employee.job_title?.name ? "الصفة الوظيفية" : null,
    employee.attendance_required && !employee.zkt_user_id ? "كود البصمة" : null,
  ].filter((item): item is string => Boolean(item));
}

export default function EmployeesList({ employees, canEdit, initialQuery = "" }: { employees: EmployeeListRow[]; canEdit: boolean; initialQuery?: string }) {
  const [query, setQuery] = useState(initialQuery);
  const [status, setStatus] = useState("all");
  const [completeness, setCompleteness] = useState("all");
  const [branch, setBranch] = useState("all");
  const [department, setDepartment] = useState("all");
  const branches = useMemo(() => [...new Set(employees.map((employee) => employee.branch?.name).filter((name): name is string => Boolean(name)))].sort((a, b) => a.localeCompare(b, "ar")), [employees]);
  const departments = useMemo(() => [...new Set(employees.map((employee) => employee.department?.name).filter((name): name is string => Boolean(name)))].sort((a, b) => a.localeCompare(b, "ar")), [employees]);
  useEffect(() => setQuery(initialQuery), [initialQuery]);
  const summary = [
    { label: "إجمالي الموظفين", count: employees.length, note: "كل السجلات", tone: "total", icon: "♙" },
    { label: "موظفون نشطون", count: employees.filter((employee) => employee.status === "active").length, note: "على رأس العمل", tone: "active", icon: "✓" },
    { label: "تحتاج مراجعة", count: employees.filter((employee) => employee.status === "needs_review").length, note: "تحقق من بياناتهم", tone: "review", icon: "!" },
    { label: "بيانات تحتاج استكمال", count: employees.filter((employee) => missingProfileData(employee).length > 0).length, note: "فرع أو صفة أو كود بصمة مطلوب", tone: "missing", icon: "◉" },
  ];
  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase("ar");
    return employees.filter((employee) => {
      const name = employee.full_name || [employee.first_name, employee.last_name].filter(Boolean).join(" ");
      const matchesText = !needle || [name, employee.employee_number, employee.zkt_user_id, employee.branch?.name, employee.department?.name, employee.job_title?.name].some((value) => value && toWesternDigits(value).toLocaleLowerCase("ar").includes(needle));
      const hasMissingData = missingProfileData(employee).length > 0;
      return matchesText && (status === "all" || employee.status === status) && (completeness === "all" || (completeness === "incomplete" ? hasMissingData : !hasMissingData)) && (branch === "all" || employee.branch?.name === branch) && (department === "all" || employee.department?.name === department);
    });
  }, [employees, query, status, completeness, branch, department]);

  return <>
    <div className="employee-stats-grid" aria-label="ملخص الموظفين">{summary.map((item) => <article className={`employee-stat-card ${item.tone}`} key={item.tone}><div className="employee-stat-top"><span>{item.label}</span><span className="employee-stat-icon" aria-hidden="true">{item.icon}</span></div><strong>{toWesternDigits(item.count)}</strong><small>{item.note}</small></article>)}</div>
    <div className="employee-tools"><label className="employee-search"><span aria-hidden="true">⌕</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="ابحث بالاسم أو الكود أو الوظيفة" aria-label="ابحث عن موظف" /></label><label className="employee-filter"><span>الفرع</span><select value={branch} onChange={(event) => setBranch(event.target.value)} aria-label="تصفية حسب الفرع"><option value="all">كل الفروع</option>{branches.map((name) => <option value={name} key={name}>{name}</option>)}</select></label><label className="employee-filter"><span>القسم</span><select value={department} onChange={(event) => setDepartment(event.target.value)} aria-label="تصفية حسب القسم"><option value="all">كل الأقسام</option>{departments.map((name) => <option value={name} key={name}>{name}</option>)}</select></label><label className="employee-filter"><span>الحالة</span><select value={status} onChange={(event) => setStatus(event.target.value)}><option value="all">كل الحالات</option>{Object.entries(statusLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label><label className="employee-filter"><span>اكتمال الملف</span><select value={completeness} onChange={(event) => setCompleteness(event.target.value)}><option value="all">كل الملفات</option><option value="incomplete">يحتاج استكمال</option><option value="complete">مكتمل</option></select></label><span className="employee-result-count">{toWesternDigits(filtered.length)} من {toWesternDigits(employees.length)} موظف</span></div>
    <div className="table-wrap employees-table-wrap"><table className="employees-list-table"><thead><tr><th>الكود الوظيفي</th><th>اسم الموظف</th><th>كود البصمة</th><th>الوظيفة</th><th>القسم</th><th>الفرع</th><th>الحالة</th><th>الإجراء</th></tr></thead><tbody>{filtered.length ? filtered.map((employee) => {
      const name = employee.full_name || [employee.first_name, employee.last_name].filter(Boolean).join(" ");
      const missing = missingProfileData(employee);
      return <tr key={employee.id}><td className="code-cell" data-label="الكود الوظيفي">{toWesternDigits(employee.employee_number)}</td><td data-label="اسم الموظف"><div className="employee-cell"><span className="employee-avatar">{name.charAt(0) || "؟"}</span><span className="employee-name-stack"><strong>{name}</strong><small className={missing.length ? "incomplete" : "complete"}>{missing.length ? `ناقص: ${missing.join("، ")}` : "الملف الأساسي مكتمل"}</small></span></div></td><td className="code-cell" data-label="كود البصمة">{toWesternDigits(employee.zkt_user_id ?? "—")}</td><td data-label="الوظيفة">{employee.job_title?.name ?? "—"}</td><td data-label="القسم">{employee.department?.name ?? "—"}</td><td data-label="الفرع">{employee.branch?.name ?? "—"}</td><td data-label="الحالة"><span className={`status-pill ${employee.status === "active" ? "green" : "amber"}`}>{statusLabels[employee.status] ?? employee.status}</span></td><td data-label="الملف"><Link className="employee-open-link" href={`/employees/${employee.id}`}>{canEdit ? "فتح الملف وتعديل" : "فتح الملف"}<span aria-hidden="true">←</span></Link></td></tr>;
    }) : <tr><td colSpan={8} className="empty-table">{employees.length ? "ما لقيناش موظف يطابق البحث أو الفلاتر المختارة." : "ما فيش موظفين في قاعدة البيانات لحد الآن. استورد ملف Excel لإضافة السجلات."}</td></tr>}</tbody></table></div>
  </>;
}

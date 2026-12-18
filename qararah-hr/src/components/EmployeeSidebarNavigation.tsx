"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export type EmployeeNavigationItem = { label: string; href: string; icon: string; breadcrumb?: string };

export default function EmployeeSidebarNavigation({ items, breadcrumb }: {
  items: EmployeeNavigationItem[]; breadcrumb: string;
}) {
  const pathname = usePathname();
  const inQararah = pathname === "/qararah365" || pathname.startsWith("/qararah365/");
  const qararahItems = items.filter(item => item.href.startsWith("/qararah365"));
  const qararahHome = qararahItems.find(item => item.href === "/qararah365");
  const qararahPages = qararahHome ? [qararahHome, ...qararahItems.filter(item => item !== qararahHome)] : qararahItems;
  const catalogItems = items.filter(item => item.href.startsWith("https://"));
  const hrItems = items.filter(item => !item.href.startsWith("/qararah365") && !item.href.startsWith("https://"));
  const exactMatch = items.some(item => item.href === pathname);
  const isActive = (item: EmployeeNavigationItem) => item.href === pathname ||
    (item.href === "/employees" && pathname.startsWith("/employees/")) ||
    (!exactMatch && item.breadcrumb === breadcrumb && (inQararah === item.href.startsWith("/qararah365")));
  const link = (item: EmployeeNavigationItem, nested = false) =>
    <Link key={item.href} className={`nav-item${nested ? " employee-nav-child" : ""}${isActive(item) ? " active" : ""}`}
      href={item.href} aria-current={isActive(item) ? "page" : undefined}>
      <span className="nav-icon" aria-hidden="true">{item.icon}</span>
      <span>{item.href === "/qararah365" && nested ? "تحليل المبيعات" : item.label}</span>
    </Link>;
  const externalLink = (item: EmployeeNavigationItem) => <a key={item.href} className="nav-item employee-nav-child"
    href={item.href} target="_blank" rel="noopener noreferrer">
    <span className="nav-icon" aria-hidden="true">{item.icon}</span><span>{item.label}</span>
  </a>;

  return <nav className="nav-list" aria-label="القائمة الرئيسية">
    {qararahPages.length > 0 && <details key={inQararah ? "qararah-current" : "qararah-closed"}
      className="employee-nav-group" open={inQararah}>
      <summary className={`nav-item employee-nav-group-trigger${inQararah ? " employee-nav-group-current" : ""}`}>
        <span className="nav-icon" aria-hidden="true">▥</span><span>قرارة 365</span>
        <span className="employee-nav-chevron" aria-hidden="true">⌄</span>
      </summary>
      <div className="employee-nav-sublist">{qararahPages.map(item => link(item, true))}</div>
    </details>}
    {catalogItems.length > 0 && <details className="employee-nav-group">
      <summary className="nav-item employee-nav-group-trigger"><span className="nav-icon" aria-hidden="true">▦</span>
        <span>كتالوج قرارة</span><span className="employee-nav-chevron" aria-hidden="true">⌄</span></summary>
      <div className="employee-nav-sublist">{catalogItems.map(externalLink)}</div>
    </details>}
    {hrItems.map(item => link(item))}
  </nav>;
}

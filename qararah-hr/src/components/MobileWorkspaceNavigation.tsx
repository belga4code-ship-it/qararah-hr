"use client";

import Link from "next/link";
import { useState } from "react";

type NavigationItem = { label: string; href: string; icon: string; breadcrumb?: string };

const employeeShortcuts: NavigationItem[] = [
  { label: "طلب إذن", href: "/effects", icon: "◷", breadcrumb: "الطلبات والقرارات" },
  { label: "بصمتي", href: "/my-attendance", icon: "◷", breadcrumb: "حضور بصمتي" },
  { label: "أهدافي", href: "/goals", icon: "◎", breadcrumb: "أهدافي" },
  { label: "تقييماتي", href: "/my-evaluations", icon: "☆", breadcrumb: "تقييماتي" },
  { label: "الإبلاغ", href: "/report", icon: "!", breadcrumb: "الإبلاغ" },
];

// Keep the employee's goals and the weekly requests close at hand on phones.
// The full directory and less frequent tools remain available under More.
const primaryRoutes = ["/", "/effects", "/goals", "/attendance"];

export default function MobileWorkspaceNavigation({ items, roleLabel, breadcrumb, compact = false }: { compact?: boolean; items: NavigationItem[]; roleLabel: string; breadcrumb: string }) {
  const [moreOpen, setMoreOpen] = useState(false);
  const isBasicEmployee = !compact && roleLabel.startsWith("موظف") && !items.some(item => item.href === "/qararah365");
  const shortcuts = isBasicEmployee
    ? [...employeeShortcuts, ...items.filter((item) => item.href === "/meeting-followup")]
    : primaryRoutes.flatMap((href) => {
      const item = items.find((candidate) => candidate.href === href);
      return item ? [item] : [];
    });
  const visibleItems = isBasicEmployee ? shortcuts : items.filter((item) => !shortcuts.some((shortcut) => shortcut.href === item.href));
  const isOnMoreRoute = visibleItems.some((item) => item.breadcrumb === breadcrumb || (item.href === "/employees" && breadcrumb === "ملف الموظف"));

  const showSheet = !isBasicEmployee && (!compact || visibleItems.length > 0);
  const sheetLabel = compact ? "قرارة 365" : "المزيد";
  return <>
    {showSheet && moreOpen && <div className="mobile-nav-backdrop" onClick={() => setMoreOpen(false)}>
      <section className="mobile-nav-sheet" role="dialog" aria-modal="true" aria-label={compact ? sheetLabel : "المزيد من صفحات النظام"} onClick={(event) => event.stopPropagation()}>
        <div className="mobile-nav-sheet-heading"><div><strong>{sheetLabel}</strong><span>{compact ? "اختر التقرير" : "اختر صفحة من النظام"}</span></div><button type="button" onClick={() => setMoreOpen(false)} aria-label="إغلاق القائمة">×</button></div>
        <nav className="mobile-nav-more-list">{visibleItems.map((item) => {
          const active = item.breadcrumb === breadcrumb || (item.href === "/employees" && breadcrumb === "ملف الموظف");
          return item.href.startsWith("https://") ?
            <a key={item.href} href={item.href} target="_blank" rel="noopener noreferrer" onClick={() => setMoreOpen(false)}>
              <span aria-hidden="true">{item.icon}</span><span>{item.label}</span><b aria-hidden="true">↗</b></a> :
            <Link key={item.href} href={item.href} className={active ? "active" : ""} aria-current={active ? "page" : undefined} onClick={() => setMoreOpen(false)}><span aria-hidden="true">{item.icon}</span><span>{item.label}</span><b aria-hidden="true">←</b></Link>;
        })}</nav>
      </section>
    </div>}
    <nav style={compact ? {gridTemplateColumns: `repeat(${shortcuts.length + Number(showSheet)}, minmax(0, 1fr))`} : undefined} className={`mobile-workspace-nav${compact ? " compact-manager" : isBasicEmployee ? " employee" : " has-more"}`} aria-label="التنقل على الهاتف">
      {shortcuts.map((item) => {
        const active = item.breadcrumb === breadcrumb || (item.href === "/employees" && breadcrumb === "ملف الموظف");
        return <Link key={item.href} href={item.href} className={`mobile-workspace-nav-item${active ? " active" : ""}`} aria-current={active ? "page" : undefined}><span aria-hidden="true">{item.icon}</span><small>{item.label}</small></Link>;
      })}
      {showSheet && <button type="button" className={`mobile-workspace-nav-item${moreOpen || isOnMoreRoute ? " active" : ""}`} aria-expanded={moreOpen} onClick={() => setMoreOpen((open) => !open)}><span aria-hidden="true">{compact ? "▥" : "⋯"}</span><small>{sheetLabel}</small></button>}
    </nav>
  </>;
}

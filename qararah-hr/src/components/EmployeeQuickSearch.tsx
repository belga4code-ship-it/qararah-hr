"use client";

import { useState } from "react";

export default function EmployeeQuickSearch({ initialValue = "" }: { initialValue?: string }) {
  const [mobileOpen, setMobileOpen] = useState(false);

  return <>
    <form action="/employees" className="employee-quick-search desktop" role="search" aria-label="البحث عن موظف">
      <span aria-hidden="true">⌕</span>
      <input key={`desktop-${initialValue}`} type="search" name="search" defaultValue={initialValue} placeholder="ابحث عن موظف بالاسم أو الرقم الوظيفي" aria-label="اسم الموظف أو الرقم الوظيفي" />
      <button type="submit">بحث</button>
    </form>
    <button className="employee-quick-search-toggle" type="button" aria-label={mobileOpen ? "إغلاق البحث" : "البحث عن موظف"} aria-expanded={mobileOpen} onClick={() => setMobileOpen((open) => !open)}>
      {mobileOpen ? "×" : "⌕"}
    </button>
    {mobileOpen && <form action="/employees" className="employee-quick-search mobile" role="search" aria-label="البحث عن موظف">
      <span aria-hidden="true">⌕</span>
      <input key={`mobile-${initialValue}`} autoFocus type="search" name="search" defaultValue={initialValue} placeholder="الاسم أو الرقم الوظيفي" aria-label="اسم الموظف أو الرقم الوظيفي" />
      <button type="submit">بحث</button>
    </form>}
  </>;
}

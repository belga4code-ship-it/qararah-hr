import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import * as display from "../src/lib/workspace-display.ts";

function component(name, mocks = {}) {
  const source = readFileSync("src/components/" + name + ".tsx", "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  }});
  const modules = {
    "react/jsx-runtime": jsx, react: React, "next/link": {default:"a"},
    "next/navigation": {usePathname:()=>"/"}, "next/image": {default:()=>null},
    "@/lib/workspace-display":display, ...mocks,
  };
  const out = {};
  new Function("exports","require",outputText)(out,key=>modules[key]);
  return out.default;
}

async function render(email, access, open = false, permissions = []) {
  const Workspace = component("EmployeeWorkspace",{
    "@/components/MobileWorkspaceNavigation":{default:component("MobileWorkspaceNavigation",
      open ? {react:{useState:()=>[true,()=>{}]}} : {})},
    "@/components/EmployeeSidebarNavigation":{default:component("EmployeeSidebarNavigation")},
    "@/components/LogoutButton":{default:()=>null},
    "@/components/EmployeeQuickSearch":{default:()=>"employee search"},
    "@/lib/qararah-report-access":{qararahReportReader:async()=>access},
  });
  return renderToStaticMarkup(await Workspace({
    userName:"Demo",email,roleLabel:"مدير النظام",breadcrumb:"الرئيسية",
    initialAccessProfile:{role:"admin",user_roles:["hr","employee","branch_manager"],additional_permissions:permissions},
  }));
}
test("stock permission alone shows only stock in the 365 menus on desktop and phone",async()=>{
  const html=await render("branch@example.test",null,true,["qararah365.stock"]);
  assert.equal(html.split('href="/qararah365/stock"').length - 1,2);
  assert.doesNotMatch(html,/href="\/qararah365(?!\/stock")|\/whatsapp-reports/);
});
test("manager desktop and phone keep attendance and the authorized 365 group",async()=>{
  const html=await render("MFK@qararah.test",{canManage:false},true);
  for(const text of ["الرئيسية","البصمة","قرارة 365","employee search","/qararah365/reps","/qararah365/command","/attendance"]) assert.ok(html.includes(text),text);
  assert.doesNotMatch(html,/المزيد|\/employees|\/payroll|\/audit|\/goals|\/effects|\/evaluations|\/meeting-followup|\/whatsapp-reports|\/qararah365\/sync|catalog-admin/);
  const phone=html.split('aria-label="التنقل على الهاتف"').at(-1);
  assert.deepEqual([...phone.matchAll(/<small>([^<]+)<\/small>/g)].map(m=>m[1]),["الرئيسية","البصمة","قرارة 365"]);
});
test("compact presentation grants no reader access and other admins keep their menu",async()=>{
  assert.doesNotMatch(await render("mfk@qararah.test",null),/قرارة 365|qararah365|المزيد/);
  const other=await render("other@qararah.test",{canManage:true});
  for(const value of ["/employees","/effects","/audit","/qararah365/sync","المزيد"]) assert.ok(other.includes(value),value);
});

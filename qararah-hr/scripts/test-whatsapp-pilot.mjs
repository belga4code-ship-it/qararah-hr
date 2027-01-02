import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as policy from "../src/lib/whatsapp-report-policy.ts";
import * as branches from "../src/lib/whatsapp-branch-dialogue-policy.ts";
import * as sales from "../src/lib/sales-command.ts";
const phone = "+10000000001";
const modules = {
  "node:crypto": await import("node:crypto"),
  "./whatsapp-report-policy": policy,
  "./whatsapp-branch-dialogue-policy": branches,
  "@/lib/whatsapp-branch-dialogue-policy": branches,
  "./sales-command": sales,
};
function load(name, extra = {}, number = phone) {
  const out = {};
  const source = readFileSync("src/lib/whatsapp-" + name + ".ts", "utf8");
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function("require", "exports", "process", code)((key) => extra[key] ?? modules[key], out, {
    env: { WHATSAPP_PILOT_PHONE: number },
  });
  return out;
}
const owner = load("owner");
const input = load("center-input");
const day = "2026-03-12";
const base = { item_group: "الواح رخام", item_code: "A1", item_name: "Dany Royal 60", stock_uom: "m2" };
const second = { ...base, item_code: "A2", item_name: "Dany Royal 120" };
function fixture(catalog = [base, second], balances, offline = false, controls = owner, cryptoModule = modules["node:crypto"]) {
  const calls = [];
  let session;
  const user = {
    name: "demo",
    enabled: true,
    owner_mode: false,
    simplified_reports: true,
    branch_id: "holding",
  };
  const commands = [
    "stock",
    "sales_center",
    "customer_group_collections",
    "customer_group_profit",
    "receivables",
    "reps_center",
  ].flatMap((key) =>
    ["gr", "sabaa"].map((id) => ({ branch_id: id, report_key: key, enabled: true, phrase: key + id })),
  );
  user.allowed_commands = commands.map((c) => c.phrase);
  const db = {
    from(table) {
      return {
        delete() {
          session = undefined;
          return this;
        },
        select() {
          return this;
        },
        eq() {
          return table === "whatsapp_report_commands" ? { data: commands } : this;
        },
        gt() {
          return this;
        },
        maybeSingle() {
          return { data: table === "whatsapp_report_users" ? user : session };
        },
        upsert(data) {
          session = data;
          return {};
        },
      };
    },
  };
  const stock = load("pilot-stock", {
    "./erpnext-sales": {
      branchConnections: async () =>
        ["sabaa", "gr", "holding"].map((id) => ({
          id,
          url: "https://example.invalid",
          key: "mock",
          secret: "mock",
          company: id,
        })),
    },
    "./erpnext-stock": {
      stockRequest: async (c, path, params) => {
        calls.push([c.id, path, params]);
        if (path.endsWith("/Item"))
          return {
            data: params.limit_start === "0" ? (typeof catalog === "function" ? catalog(c.id) : catalog) : [],
          };
        if (path.includes("Selling")) return { data: { selling_price_list: "standard" } };
        if (path.includes("Price"))
          return {
            data: [
              { ...base, customer: "private", price_list: "standard", currency: "LYD", price_list_rate: 333 },
              { ...base, price_list: "standard", currency: "LYD", price_list_rate: 81 },
            ],
          };
        if (path.includes("Sales%20Invoice"))
          return { data: [{ item_code: "A1", posting_date: "2026-03-05" }] };
        const filters = JSON.parse(params.filters);
        assert.equal(filters.company, c.id);
        if (params.report_name === "Stock Balance" && !filters.include_zero_stock_items) {
          if (offline && c.id === "sabaa") throw Error("sensitive value");
          const items = typeof catalog === "function" ? catalog(c.id) : catalog;
          return {
            message: {
              result: balances
                ? balances(c.id, items)
                : items.flatMap((item) => [
                    { ...item, warehouse: "Store A", bal_qty: 80 },
                    { ...item, warehouse: "Store B", bal_qty: 20 },
                  ]),
            },
          };
        }
        if (c.id === "sabaa") throw Error("sensitive value");
        const common = { ...base, item_code: filters.item_code };
        return {
          message: {
            result:
              params.report_name === "Stock Balance"
                ? [
                    { ...common, warehouse: "Store A", bal_qty: 80 },
                    { ...common, warehouse: "Store B", bal_qty: 20 },
                  ]
                : [
                    { ...common, posting_date: "2026-03-05", stock_qty: 30 },
                    { ...common, posting_date: "2026-03-06", stock_qty: -5 },
                    { ...common, posting_date: "2026-02-03", stock_qty: 20 },
                    { ...common, posting_date: "2026-02-20", stock_qty: 30 },
                  ].filter((row) => row.posting_date >= filters.from_date),
          },
        };
      },
    },
  });
  const pilot = load("pilot", {
    "node:crypto": cryptoModule,
    "./supabase/admin": { createAdminClient: () => db },
    "./whatsapp-owner": controls,
    "./whatsapp-center-input": input,
    "./whatsapp-group-interaction": { parseGroupInteraction: () => null },
    "./whatsapp-branch-dialogue-store": { cancelBranchDialogue: async () => {} },
    "./whatsapp-pilot-stock": stock,
    "./whatsapp-period-report": { periodReport: async (ids, period) => ({ summary: [period, ...ids] }) },
    "./whatsapp-owner-finance": { ownerFinance: async (access, mode) => mode + Object.keys(access) },
    "./erpnext-group-collections": {
      fetchCustomerGroupCollections: async (id) => ({
        asOf: day,
        receiptsAvailable: true,
        rows: [
          { currency: id === "gr" ? "LYD" : "USD", openingDebt: 20, closingDebt: 40, totalCashReceived: 15 },
        ],
      }),
    },
  });
  const send = (text, number = phone, save = true) =>
    pilot.handlePilot(number, text, user, commands, save, day, () => {});
  const click = (menu, index) => send(owner.ownerButtonCommand(menu.quickMenu.buttons[index].id, phone));
  return { send, click, user, calls, stock, commands, db, pilot };
}
test("legacy single-number override, no owner takeover or interference with legacy interactions", async () => {
  const { send, user, calls } = fixture();
  assert.equal(await send("داني رويال", "+10000000002"), null);
  assert.equal(owner.ownerButtonCommand("qararah.pilot.sales", "+10000000002"), undefined);
  assert.equal(load("owner", {}, "").pilotPhone(phone), false);
  assert.equal(await send("مخزون السبعة"), null);
  assert.equal(await send("كل التقارير"), null);
  assert.equal(await send("فحص الفروع"), null);
  assert.equal(await send("2"), null);
  user.owner_mode = true;
  assert.equal(await send("السلام عليكم"), null);
  user.owner_mode = false;
  user.simplified_reports = false;
  assert.equal(await send("داني رويال"), null);
  assert.equal(calls.length, 0);
});
test("sales menu, weekly PDF and separate currencies for receipts and debt", async () => {
  const { send, click } = fixture();
  const home = await send("السلام عليكم");
  assert.deepEqual(
    home.quickMenu.buttons.map((b) => b.text),
    ["📊 المبيعات", "💰 المالية", "📦 المخزون"],
  );
  const weekly = await click(await click(home, 0), 1);
  assert.match(weekly.text, /week/);
  const download = await click(await click(weekly, 2), 1);
  assert.deepEqual((await click(download, 0)).document.formats, ["pdf"]);
  const finance = await click(home, 1);
  const receipts = await click(finance, 0);
  assert.match(receipts.text, /15 LYD/);
  assert.match(receipts.text, /15 USD/);
  assert.doesNotMatch(receipts.text, /30 LYD/);
  assert.match((await click(finance, 1)).text, /الرصيد الحالي 40/);
  assert.match((await click(finance, 2)).text, /profitcustomer_group_profit/);
  assert.equal((await send("مبيعات الشهر", phone, false)).imageReport, undefined);
});
test("Arabic and English search, variants, warehouses, returns and superseded buttons", async () => {
  const { send, click, calls } = fixture(undefined, undefined, true);
  const choices = await send("داني ريال");
  assert.equal(choices.quickMenu.buttons.length, 2);
  const stock = await click(choices, 0);
  assert.match(stock.text, /100 m2/);
  assert.match(stock.text, /البيانات مش متاحة/);
  assert.doesNotMatch(stock.text, /sensitive/);
  assert.match((await click(stock, 2)).text, /Store B/);
  assert.match((await click(stock, 1)).text, /انتهت/);
  const direct = await send("داني رويال 60");
  assert.match(direct.text, /Dany Royal 60/);
  const motion = await click(direct, 1);
  assert.match(motion.text, /25 مقابل 20/);
  assert.match(motion.text, /تقديرية 2 شهر/);
  const price = await click(await send("Dany Royal 60"), 0);
  assert.match(price.text, /81 LYD/);
  assert.doesNotMatch(price.text, /333|private/);
  assert.ok(calls.every(([id]) => id !== "holding"));
});
test("removed stock grant makes an old choice unusable", async () => {
  const { send, click, commands, calls } = fixture();
  const choices = await send("داني رويال");
  commands.find((c) => c.phrase === "stockgr").enabled = false;
  const count = calls.length;
  assert.match((await click(choices, 1)).text, /صلاحية/);
  assert.equal(calls.length, count);
});

test("catalog spelling for Dino Royal matches both joined and separate Arabic words", async () => {
  const stock = load("pilot-stock", {
    "./erpnext-sales": {
      branchConnections: async () => [
        { id: "gr", company: "demo", url: "https://example.invalid", key: "mock", secret: "mock" },
      ],
    },
    "./erpnext-stock": {
      stockRequest: async (c, path, params) =>
        params.report_name === "Stock Balance"
          ? {
              message: {
                result: [base, second].map((item) => ({ ...item, warehouse: "Demo", bal_qty: 10 })),
              },
            }
          : {
              data:
                params.limit_start === "0"
                  ? [
                      { ...base, item_name: "ألواح دينورويال تركي  3 سم" },
                      { ...second, item_name: "ترابيع دينو رويال ايطالي 20*90" },
                      { ...base, item_code: "X", item_name: "ألواح جرانيت امبريال قولد" },
                    ]
                  : [],
            },
    },
  });
  for (const q of ["داني ريال", "داني رويال", "دانيوريال", "Dino Royal", "دينورويال"]) {
    assert.equal((await stock.searchProducts(["gr"], q, "all", day)).products.length, 2, q);
  }
  assert.equal((await stock.searchProducts(["gr"], "دينو رويال 3 سم", "all", day)).products.length, 1);
});

const rows = (menu) => menu.listMenu.sections[0].rows;
const select = (send, menu, n) => send(owner.ownerButtonCommand(rows(menu)[n - 1].id, phone));
test("list IDs survive QR and Cloud formats and only work for the current pilot menu", async () => {
  const { buildListMessage, getInteractiveResponse } = await import("@whiskeysockets/baileys");
  const { send } = fixture();
  const menu = await send("00");
  assert.equal(rows(menu).length, 10);
  const cloud = owner.cloudListPayload(menu.listMenu);
  assert.equal(cloud.type, "list");
  const id = buildListMessage(menu.listMenu).sections[0].rows[0].rowId;
  assert.equal(id, cloud.action.sections[0].rows[0].id);
  assert.equal(
    getInteractiveResponse({ listResponseMessage: { singleSelectReply: { selectedRowId: id } } }).id,
    id,
  );
  assert.equal(owner.ownerButtonCommand(id, "+10000000002"), undefined);
  assert.match((await select(send, menu, 6)).text, /اسم الصنف/);
  assert.match((await select(send, menu, 1)).text, /القائمة مش متاحة/);
  await send("00");
  assert.deepEqual(await send("١٠"), { forward: "كل التقارير" });
});
test("stock pages support local numbers, previous page, returning from an item and revoked permissions", async () => {
  const { send, user } = fixture(
    Array.from({ length: 21 }, (_, i) => ({
      ...base,
      item_name: "Dany Royal 60 " + String(i + 1).padStart(2, "0"),
      item_code: "D" + i,
    })),
  );
  const first = await send("داني ريال");
  assert.equal(rows(first).length, 10);
  const middle = await send("١٠");
  assert.equal(rows(middle).length, 10);
  const last = await select(send, middle, 9);
  assert.equal(rows(last).length, 5);
  const again = await send("5");
  assert.equal(rows(again)[0].title, rows(middle)[0].title);
  const item = await send("١");
  assert.ok(item.text.includes(rows(middle)[0].title.slice(3)));
  const back = await select(send, item, 7);
  assert.equal(rows(back)[0].title, rows(middle)[0].title);
  user.allowed_commands = user.allowed_commands.filter((key) => !key.startsWith("stock"));
  assert.equal((await select(send, back, 1)).listMenu, undefined);
});
test("six monthly net quantities and latest posted sale", async () => {
  const { send } = fixture();
  const item = await send("Dany Royal 60");
  const months = await select(send, item, 4);
  assert.match(months.text, /2026-03 · 25 m2/);
  assert.match(months.text, /2026-02 · 50 m2/);
  assert.match((await select(send, months, 5)).text, /2026-03-05/);
});

test("monthly cards split currencies, refresh PDF grants and reject stale details", async () => {
  const { send, click, user } = fixture();
  const receipts = await send("تحصيل الشهر");
  assert.equal(receipts.imageReport.key, "pilot_receipts");
  assert.deepEqual(
    receipts.imageReport.rows.map((r) => r.slice(1)),
    [
      ["LYD", 15],
      ["USD", 15],
    ],
  );
  const details = await click(receipts, 0);
  assert.match(details.text, /15 USD/);
  assert.equal(details.imageReport, undefined);
  assert.match((await click(receipts, 1)).text, /انتهت/);
  const debt = await send("مديونيات الشهر");
  const pdf = await click(debt, 1);
  assert.deepEqual(pdf.document.rows[0].slice(2), [20, 40, 20]);
  assert.deepEqual(pdf.document.formats, ["pdf"]);
  assert.equal(pdf.document.retryPermissions.length, 2);
  user.allowed_commands = [];
  assert.equal((await click(pdf, 1)).document, undefined);
});
test("balance card keeps price, net sold, missing values and permission scope separate", async () => {
  const { send, user, calls } = fixture(undefined, undefined, true);
  const item = await send("Dany Royal 60");
  assert.deepEqual(item.imageReport.rows[0].slice(1), ["m2", 100, 25, "81 LYD"]);
  assert.equal(item.imageReport.rows[1][2], null);
  assert.equal((await select(send, item, 9)).document.key, "pilot_balance");
  user.allowed_commands = user.allowed_commands.filter((k) => !k.startsWith("sales_center"));
  calls.length = 0;
  assert.equal((await send("Dany Royal 60")).imageReport.rows[0][3], null);
  assert.ok(!calls.some(([, , params]) => params.report_name === "Item-wise Sales Register"));
});

const product = (item_code, item_group, item_name) => ({ ...base, item_code, item_group, item_name });
const commercial = [
  product("110010", "الواح رخام 2 سم", "ألواح داينو رويال"),
  product("110011", "الواح جرانيت 3 سم", "دينو رويال"),
  product("150010", "الواح كوارتز صناعي 3 سم", "داينو رويال"),
  product("140678", "مجموعة الترابيع", "ترابيع دينورويال تركي لايت 30*60"),
  product("160618", "مجموعة الدرج بدون مرايا", "داينو رويال 150 بدون مرايا"),
  product("140235", "مجموعة الدرج والمرايا", "مرايات داينو رويال"),
  product("120001", "شرائح جرانيت 3 سم", "دينو رويال"),
];
test("the eight stock choices use ERP groups, not the numeric prefix, and exclude noncommercial items", async () => {
  const { send, calls } = fixture([
    ...commercial,
    ...[
      "رخام قص",
      "جرانيت قص",
      "كوارتز قص",
      "الخدمات",
      "المواد التشغيلية و قطع الغيار",
      "مواد التشغيل",
      "قطع الغيار",
    ].map((g, i) => product("41000" + i, g, "داينو رويال")),
  ]);
  for (const [i, p] of commercial.entries()) {
    const menu = await send("المخزون");
    assert.equal(rows(menu).length, 8);
    const prompt = await select(send, menu, i + 1);
    assert.match(prompt.text, /ابعث اسم الصنف/);
    const result = await send("داني ريال");
    assert.ok(result.text.includes(p.item_code), result.text);
    assert.equal(result.imageReport.key, "pilot_balance");
  }
  await send("المخزون");
  await send("٨");
  assert.equal(rows(await send("داينو رويال")).length, 7);
  assert.ok(
    calls
      .filter(([, path]) => path.endsWith("/Item"))
      .every(([, , p]) => JSON.parse(p.fields).includes("item_group")),
  );
  assert.match((await send("410000")).text, /ما لقيناش/);
});
test("stock category survives a miss, resets on home, supports Arabic codes and direct searches", async () => {
  const { send } = fixture(commercial);
  await send("المخزون");
  await send("٤");
  assert.match((await send("160618")).text, /ما لقيناش/);
  assert.match((await send("داني رويال")).text, /140678/);
  await send("الدروج");
  await send("00");
  assert.match((await send("١٤٠٦٧٨")).text, /140678/);
  assert.match((await send("أرضيات داينو رويال")).text, /140678/);
  assert.match((await send("دروج داني رويال")).text, /160618/);
});
test("same code across branches stays separate for stair and mirror; no balance request to other branch", async () => {
  const { send, calls } = fixture((id) => [
    id === "gr"
      ? product("140235", "مجموعة الدرج - قطع", "درج تندرا قري")
      : product("140235", "مجموعة الدرج والمرايا", "مرايات تندرا قري"),
  ]);
  const list = await send("140235");
  assert.match(list.text, /تسجيلات مختلفة/);
  assert.equal(rows(list).length, 2);
  assert.match(list.text, /السبعة/);
  calls.length = 0;
  const stairs = await send("دروج تندرا");
  assert.match(stairs.text, /درج تندرا/);
  assert.ok(calls.every(([id, path]) => id === "gr" || path.endsWith("/Item")));
});

test("direct Libyan phrasing, service exclusions and category permission recheck", async () => {
  const { send, user, calls } = fixture(commercial);
  assert.match((await send("نبي نبحث على الترابيع داني رويال")).text, /140678/);
  const menu = await send("المخزون");
  user.allowed_commands = user.allowed_commands.filter((key) => !key.startsWith("stock"));
  calls.length = 0;
  assert.match((await select(send, menu, 4)).text, /صلاحية/);
  assert.equal(calls.length, 0);
  assert.equal(await send("١٤٠٦٧٨", "+10000000002"), null);
});

test("identical names and codes in distinct ERP groups never merge", async () => {
  const { send } = fixture((id) => [
    product("130096", id === "gr" ? "مجموعة الترابيع" : "الواح رخام", "داينو رويال"),
  ]);
  const menu = await send("130096");
  assert.equal(rows(menu).length, 2);
  assert.match(menu.text, /تسجيلات مختلفة/);
  assert.match(menu.text, /مجموعة الترابيع/);
});

test("search hides zero, negative and net-zero balances before pagination and names only stocked branches", async () => {
  const items = Array.from({ length: 100 }, (_, i) => ({ ...base, item_code: String(130000 + i) }));
  const { send, calls } = fixture(items, (id, items) =>
    items.flatMap((item, i) => [
      { ...item, warehouse: "A", bal_qty: i === 0 ? 10 : i === 1 ? -1 : i >= 98 && id === "gr" ? 5 : 0 },
      { ...item, warehouse: "B", bal_qty: i === 0 ? -10 : 0 },
    ]),
  );
  const result = await send("داني رويال");
  assert.equal(rows(result).length, 2);
  assert.match(result.text, /130098/);
  assert.match(result.text, /130099/);
  assert.doesNotMatch(result.text, /130000|130001|السبعة/);
  const reports = calls.filter(([, , p]) => p.report_name === "Stock Balance");
  assert.equal(reports.length, 2);
  for (const [company, , p] of reports)
    assert.deepEqual(JSON.parse(p.filters), { company, from_date: day, to_date: day });
});
test("direct numeric lookup never opens a zero card; outages are reported separately", async () => {
  const { send, calls } = fixture([product("140678", "مجموعة الترابيع", "ترابيع دينورويال")], (id, items) => {
    if (id === "sabaa") throw Error("private");
    return [{ ...items[0], warehouse: "A", bal_qty: 0 }];
  });
  const result = await send("١٤٠٦٧٨");
  assert.match(result.text, /بحث غير مكتمل في السبعة/);
  assert.match(result.text, /ما لقيناش صنف مطابق برصيد موجب/);
  assert.doesNotMatch(result.text, /private|140678/);
  assert.equal(result.imageReport, undefined);
  assert.ok(calls.every(([, path, p]) => path.endsWith("/Item") || p.report_name === "Stock Balance"));
});
test("an invalid warehouse cannot turn a partial balance into available stock", async () => {
  const { send } = fixture([base], () => [
    { ...base, warehouse: "A", bal_qty: 8 },
    { ...base, warehouse: "B", bal_qty: null },
  ]);
  const result = await send("داني رويال");
  assert.match(result.text, /بحث غير مكتمل/);
  assert.equal(result.imageReport, undefined);
});

test("third choice refreshes its exact branch and code without relying on the ERP item filter", async () => {
  const items = ["130101", "130102", "130103"].map((code, i) =>
    product(code, "مجموعة الترابيع", "ترابيع داينو رويال " + (i + 1)),
  );
  let qty = 35;
  const { send, calls } = fixture(
    (id) => (id === "gr" ? items : []),
    (_, items) =>
      items.map((item) => ({ ...item, warehouse: "A", bal_qty: item.item_code === "130103" ? qty : 900 })),
  );
  const menu = await send("داني رويال");
  assert.equal(rows(menu).length, 3);
  qty = 29;
  const chosen = await send("3");
  assert.deepEqual(
    chosen.imageReport.rows.map((r) => r[2]),
    [29],
  );
  assert.ok(chosen.imageReport.summary.some((s) => s.includes("130103")));
  const stockCalls = calls.filter(([, , p]) => p.report_name === "Stock Balance");
  assert.equal(stockCalls.length, 2);
  assert.ok(stockCalls.every(([id, , p]) => id === "gr" && !JSON.parse(p.filters).item_code));
  const pdf = await select(send, chosen, 10);
  assert.equal(pdf.document.rows.length, 1);
  assert.deepEqual(pdf.document.retryPermissions.sort(), ["sales_centergr", "stockgr"]);
});

test("failed refresh offers retry without blank card or stale quantity and accepts fresh explicit zero", async () => {
  let qty = 27;
  const { send, click } = fixture(
    (id) => (id === "gr" ? [base, second] : []),
    (_, items) => {
      if (qty === null) throw Error("sensitive");
      return items.map((item) => ({ ...item, warehouse: "A", bal_qty: qty }));
    },
  );
  await send("داني رويال");
  qty = null;
  const failed = await send("1");
  assert.equal(failed.imageReport, undefined);
  assert.match(failed.text, /تعذّر تحديث/);
  assert.doesNotMatch(failed.text, /sensitive|27 m2/);
  qty = 0;
  const updated = await click(failed, 0);
  assert.equal(updated.imageReport.rows[0][2], 0);
});

test("approved owner gets the new menu, personalized greeting and stock without changing owner privileges", async () => {
  const controls = {
    ...owner,
    pilotPhone: (number, id, mode) => number === phone && id === "demo-owner" && mode === true,
  };
  const { send, user } = fixture(undefined, undefined, false, controls);
  Object.assign(user, { name: "مدير تجريبي", id: "demo-owner", owner_mode: true, simplified_reports: false });
  const menu = await send("السلام عليكم");
  assert.match(menu.text, /مدير تجريبي/);
  assert.equal(rows(menu).length, 10);
  const stock = await select(send, menu, 6);
  assert.equal(rows(stock).length, 8);
  assert.equal((await send("Dany Royal 60")).imageReport.key, "pilot_balance");
  assert.equal(user.owner_mode, true);
  user.allowed_commands = user.allowed_commands.filter((k) => !k.startsWith("stock"));
  assert.equal(rows(await send("00")).length, 9);
  assert.match((await send("المخزون")).text, /صلاحية/);
  user.id = "different";
  assert.equal(await send("00"), null);
});
test("disabled registration or different phone cannot use the menu via sender lookup", async () => {
  const user = {
    id: "fake",
    enabled: true,
    owner_mode: false,
    simplified_reports: true,
    branch_id: "holding",
  };
  const db = {
    from: () => ({
      select() {
        return this;
      },
      eq() {
        return this;
      },
      maybeSingle() {
        return { data: user };
      },
    }),
  };
  const controls = load("owner", { "node:crypto": await import("node:crypto") });
  assert.equal(await controls.pilotSenderId(db, phone), user.id);
  assert.equal(await controls.pilotSenderId(db, "+10000000002"), undefined);
  user.enabled = false;
  assert.equal(await controls.pilotSenderId(db, phone), undefined);
  user.enabled = true;
  user.owner_mode = true;
  assert.equal(await controls.pilotSenderId(db, phone), undefined);
  assert.equal(load("owner", {}, "off").pilotPhone(phone, "fake"), false);
});

test("Libyan stock requests match repeated dimensions, Arabic digits and size separators", async () => {
  const catalog = [
    product("130001", "مجموعة الترابيع", "ترابيع داينو رويال 2*60*60"),
    product("130002", "مجموعة الترابيع", "ترابيع داينو رويال 2x60x30"),
    product("130003", "مجموعة الترابيع", "ترابيع داينو رويال 2×60×30.5"),
  ];
  const { send } = fixture(catalog);
  for (const query of [
    "قداش عندنا من ترابيع داني ريال مقاس ٦٠ في ٦٠؟",
    "عندنا دينورويال 60x60 في المخزون",
    "Dino Royal 60×60",
  ]) {
    assert.match((await send(query)).text, /130001/, query);
  }
  assert.match((await send("ترابيع داينو رويال 30*60")).text, /130002/);
  assert.match((await send("ترابيع داينو رويال ٣٠٫٥ في ٦٠")).text, /130003/);
});

test("stock choices show only confirmed net quantities without extra balance requests", async () => {
  const { send, calls } = fixture([base, second], (id, items) =>
    items.flatMap((item) => [
      { ...item, warehouse: "A", bal_qty: id === "gr" ? 15.125 : 0 },
      { ...item, warehouse: "B", bal_qty: id === "gr" ? -3 : 0 },
    ]),
  );
  const menu = await send("داني ريال");
  assert.equal(rows(menu).length, 2);
  assert.match(rows(menu)[0].description, /12\.125/);
  assert.doesNotMatch(menu.text, /السبعة/);
  assert.equal(calls.filter(([, , p]) => p.report_name === "Stock Balance").length, 2);
});

test("first menu option 3 opens authorized debt branches by number and by tap", async () => {
  const { pilot, db, commands, user } = fixture();
  user.id = "demo";
  const centers = load("centers", {
    "@/lib/whatsapp-pilot": pilot, "@/lib/whatsapp-owner": owner,
    "@/lib/whatsapp-center-input": input, "@/lib/whatsapp-report-policy": policy,
    "@/lib/whatsapp-menu": load("menu", { "@/lib/whatsapp-report-policy": policy }),
    "@/lib/whatsapp-branch-dialogue-store": { cancelBranchDialogue: async () => {} },
    "@/lib/supabase/admin": { createAdminClient: () => db },
    "@/lib/qararah-exchange": { tripoliDate: () => day },
    "@/lib/sales-command": sales,
  });
  const send = text => centers.handleCenter(phone, text, user, commands, true, () => {});
  const home = await send("00");
  assert.match(rows(home)[2].title, /^3\. مديونية الزبائن/);
  assert.match((await select(send, home, 3)).text, /7\. السبعة/);
  assert.match((await send("7")).text, /الحد الأدنى/);
  assert.deepEqual((await send("٣")).actual, {branch:"sabaa",minimum:5000});
  assert.deepEqual((await send("حد ٢٥٠٠")).actual, {branch:"sabaa",minimum:2500});
  await send("00");
  user.allowed_commands = user.allowed_commands.filter(key => !key.endsWith("sabaa"));
  const menu = await send("٣");
  assert.match(menu.text, /الجي آر/);
  assert.doesNotMatch(menu.text, /السبعة/);
  user.allowed_commands = user.allowed_commands.filter(key => !key.startsWith("customer_group_collections"));
  assert.doesNotMatch((await send("00")).text, /مديونية الزبائن/);
});

test("previous month in sales and report menus, aliases, downloads and revoked access", async () => {
  const { send, user, click } = fixture();
  const menu = await send("قسم المبيعات");
  const labels = (message) => {
    assert.equal(message.listMenu, undefined);
    assert.doesNotMatch(message.text, /\*1\*/);
    return message.quickMenu.buttons.map(b => b.text);
  };
  assert.match(labels(menu)[2], /الشهر السابق/);
  const month = await click(menu, 0);
  assert.deepEqual(labels(month), ["📆 الشهر السابق", "🏢 مقارنة الفروع", "📋 المزيد"]);
  const previous = await click(month, 0);
  assert.deepEqual(previous.imageReport.summary, ["lastMonth", "gr", "sabaa"]);
  assert.deepEqual(labels(previous), ["📅 الشهر الحالي", "🏢 مقارنة الفروع", "📋 المزيد"]);
  assert.match((await click(month, 2)).text, /انتهت/);
  const more = await click(previous, 2);
  assert.deepEqual(labels(more), ["🏆 المندوبين", "📥 تحميل", "🔙 رجوع"]);
  assert.equal(owner.ownerButtonCommand(more.quickMenu.buttons[0].id, phone), "المندوبين");
  const back = await click(more, 2);
  assert.equal(back.imageReport, undefined);
  assert.deepEqual(labels(back), labels(previous));
  const download = await click(await click(back, 2), 1);
  const pdf = await click(download, 0);
  assert.deepEqual(pdf.document.summary, previous.imageReport.summary);
  for (const word of ["الشهر السابق","الشهر الماضي","الشهر اللي فات","مبيعات الشهر السابق"]) {
    assert.deepEqual((await send(word)).imageReport.summary, previous.imageReport.summary);
  }
  assert.equal((await click(previous, 0)).imageReport.summary[0], "month");
  assert.equal((await click(month, 1)).imageReport.summary[0], "branches");
  user.allowed_commands = user.allowed_commands.filter(k => !k.startsWith("reps_center"));
  const restricted = await click(await send("مبيعات الشهر"), 2);
  assert.deepEqual(labels(restricted), ["📥 تحميل", "🔙 رجوع"]);
  user.allowed_commands = [];
  assert.match((await send("الشهر السابق")).text, /صلاحية/);
});
test("Tameer manager previous month excludes holding from image and Excel permissions",async()=>{
  const {send,user,commands,click} = fixture(undefined,undefined,false,owner,{
    createHash:()=>({update:()=>({digest:()=>"fee50bd6ef3fc7a0cbeb31a9f23167a05e82723c874ce2cb6980ce9265113d38"})}),
  });
  commands.push({branch_id:"holding",report_key:"sales_center",enabled:true,phrase:"sales_centerholding"});
  user.allowed_commands.push("sales_centerholding");
  const previous=await send("الشهر السابق");
  assert.deepEqual(previous.imageReport.summary,["lastMonth","gr","sabaa"]);
  const excel = await click(await click(await click(previous,2),1),1);
  assert.deepEqual(excel.document.formats,["excel"]);
  assert.deepEqual(excel.document.summary,previous.imageReport.summary);
  assert.ok(!excel.document.retryPermissions.includes("sales_centerholding"));
});

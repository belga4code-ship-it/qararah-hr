import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import ts from "typescript";
import { readFileSync } from "node:fs";
import * as events from "../src/lib/whatsapp-customer-events.ts";
import * as sales from "../src/lib/sales-command.ts";
import * as policy from "../src/lib/whatsapp-report-policy.ts";

const today = "2026-03-31",
  morning = new Date(today + "T07:00:00Z"),
  early = new Date(today + "T05:00:00Z");
const bill = {
  name: "S-1",
  posting_date: today,
  customer: "A",
  customer_name: "Example",
  customer_group: "X",
  currency: "LYD",
  grand_total: 1000,
  party_account_currency: "LYD",
  outstanding_amount: 600,
};
const payment = {
  name: "P-1",
  party: "A",
  party_name: "Example",
  posting_date: today,
  paid_amount: 400,
  paid_from_account_currency: "LYD",
};
const timed = (days) => ({ ...bill, name: "timed-" + days, posting_date: sales.shift(today, -days) });
function load(name, mocks, env) {
  const code = ts.transpileModule(readFileSync("src/lib/whatsapp-" + name + ".ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const out = {};
  new Function("exports", "require", "process", code)(out, (key) => mocks[key], { env });
  return out;
}
function fixture(localDay = today) {
  const env = {
    WHATSAPP_CUSTOMER_ALERTS: "sample",
    WHATSAPP_QR_ALLOWED: "true",
    WHATSAPP_ERP_READ_ONLY_CONFIRMED: "true",
  };
  const commands = ["sales_center", "receivables", "customer_group_collections"].map((k) => ({
    report_key: k,
    branch_id: "gr",
    enabled: true,
    phrase: k,
  }));
  const account = {
    phone: "+10000000001",
    id: "target",
    enabled: true,
    branch_id: "holding",
    allowed_commands: commands.map((c) => c.phrase),
    owner_mode: false,
    simplified_reports: true,
  };
  const state = {
    env,
    account,
    events: [],
    history: new Map(),
    calls: 0,
    sales: [],
    payments: [],
    open: [],
    first: true,
  };
  const db = {
    from(table) {
      let rows =
        table === "whatsapp_report_settings"
          ? [{ id: true, provider: "qr", enabled: true }]
          : table === "whatsapp_report_users"
            ? [{ ...account, id: "someone", phone: "+10000000002" }, account]
            : table === "whatsapp_report_commands"
              ? commands
              : [...state.history.values()];
      return {
        select() {
          return this;
        },
        eq(k, v) {
          rows = rows.filter((r) => r[k] === v);
          return this;
        },
        in(k, vs) {
          rows = rows.filter((r) => vs.includes(r[k]));
          return this;
        },
        single() {
          return { data: rows[0] };
        },
        maybeSingle() {
          return { data: rows[0] };
        },
        then(resolve) {
          resolve({ data: rows });
        },
        upsert(values) {
          rows = [];
          for (const row of [values].flat()) {
            if (!state.history.has(row.message_id)) {
              const saved = { ...row, id: row.message_id };
              rows.push(saved);
              state.history.set(row.message_id, saved);
            }
          }
          return this;
        },
        update(data) {
          const filters = [];
          const run = () => {
            const found = rows.find((r) => filters.every(([key, v]) => r[key] === v));
            if (found) Object.assign(found, data);
            return { data: found };
          };
          return {
            eq(k, v) {
              filters.push([k, v]);
              return this;
            },
            select() {
              return this;
            },
            maybeSingle: run,
            then(resolve) {
              resolve(run());
            },
          };
        },
      };
    },
  };
  const daily = load(
    "customer-daily",
    {
      "./sales-command": sales,
      "./whatsapp-customer-events": events,
      "./rep-performance": { approvedCustomerGroups: () => ({ X: "rep" }) },
      "./whatsapp-customer-source": {
        closingInvoices: async () => {
          if (state.missing) throw Error("offline");
          return state.open;
        },
        customerSource: () => ({
          posted: async () => state.sales,
          receipts: async () => state.payments,
          firstId: async () => {
            if (state.revoke) account.allowed_commands = [];
            return state.sales[0].name;
          },
        }),
      },
    },
    env,
  );
  const worker = load(
    "customer-alerts",
    {
      "node:crypto": crypto,
      "./whatsapp-customer-daily": daily,
      "./supabase/admin": { createAdminClient: () => db },
      "./whatsapp-owner": {
        customerTrialRecipient: (phone, id) => phone === "+10000000001" && id === "target",
      },
      "./whatsapp-report-policy": policy,
      "./whatsapp-customer-events": events,
      "./sales-command": sales,
      "./rep-performance": { approvedCustomerGroups: () => ({ X: "rep" }) },
      "./qararah-exchange": { tripoliDate: () => localDay },
      "./whatsapp-qr-runtime": {
        qrStatus: () => ({ status: "connected" }),
        sendQrReport: async (phone, text, report) => {
          state.report = report;
          state.events.push({ phone, text });
          if (state.fail) throw Error("timeout");
        },
      },
      "./erpnext-sales": {
        branchConnections: async () => {
          state.calls++;
          return ["gr", "holding"].map((id) => ({ id, name: id, company: id, key: "test", secret: "test" }));
        },
      },
      "./whatsapp-customer-source": {
        customerSource: (c) => {
          assert.equal(c.id, "gr");
          return {
            recent: async () => state.sales,
            receipts: async () => state.payments,
            open: async () => state.open,
            first: async () => {
              if (state.revoke) account.enabled = false;
              return state.first;
            },
          };
        },
      },
    },
    env,
  );
  state.tick = (now = early) => worker.checkCustomerAlerts(now);
  return state;
}
test("demo is one-time, restricted, restart-safe, and does not fetch live data", async () => {
  const s = fixture();
  await Promise.all([s.tick(), s.tick()]);
  await s.tick();
  assert.deepEqual(s.events, [{ phone: s.account.phone, text: events.customerSample() }]);
  assert.equal(s.calls, 0);
  for (const patch of [
    { id: "new" },
    { phone: "+10000000003" },
    { enabled: false },
    { owner_mode: true },
    { allowed_commands: [] },
  ]) {
    const other = fixture();
    Object.assign(other.account, patch);
    await other.tick();
    assert.deepEqual(other.events, []);
  }
});
test("ambiguous send failure retains claim", async () => {
  const s = fixture();
  s.fail = true;
  await assert.rejects(s.tick());
  await s.tick();
  assert.equal(s.events.length, 1);
  assert.equal([...s.history.values()][0].send_status, "failed");
});
test("no historical transactions on activation; new invoice, payment and ageing once", async () => {
  const s = fixture();
  s.env.WHATSAPP_CUSTOMER_ALERTS = "true";
  s.sales = [timed(1)];
  s.payments = [{ ...payment, name: "old", posting_date: sales.shift(today, -1) }];
  await s.tick();
  assert.equal(s.events.length, 1);
  s.sales.push(bill);
  s.payments.push(payment);
  s.open = [bill, timed(30), timed(60), timed(90), timed(91)];
  await s.tick(morning);
  await s.tick(morning);
  assert.equal(s.events.length, 4);
  assert.match(s.events[1].text, /أول شراء/);
  assert.match(s.events[2].text, /400 LYD/);
  assert.match(s.events[3].text, /سندات قبض أمس · 400 LYD/);
  assert.ok(!JSON.stringify([...s.history.values()]).includes("Example"));
});
test("customer activity is dropped if access changes before delivery", async () => {
  const s = fixture();
  s.env.WHATSAPP_CUSTOMER_ALERTS = "true";
  await s.tick();
  s.revoke = true;
  s.sales.push(bill);
  await s.tick();
  assert.equal(s.events.length, 1);
});
test("only positive unpaid invoices at boundaries; older balances grouped by currency", () => {
  const result = events.agedInvoices(
    [29, 30, 31, 60, 90, 91, 150].map(timed).concat([
      { ...timed(30), outstanding_amount: 0 },
      { ...timed(130), party_account_currency: "USD" },
    ]),
    today,
  );
  assert.equal(result.lines.length, 4);
  assert.equal(result.totals.length, 5);
  assert.match(result.totals.join(" "), /600 USD/);
  assert.equal(events.saleAlert("gr", bill, false, []), "");
  assert.match(events.saleAlert("gr", bill, false, [timed(60)]), /دين سابق/);
  assert.match(events.receiptAlert("gr", payment, null), /غير متاح/);
  assert.match(events.receiptAlert("gr", payment, []), /ما فيش فواتير/);
});
test("ERP calls scope authorized company, submitted sales, customer receipts and first purchase", async () => {
  const requests = [];
  const { customerSource } = load(
    "customer-source",
    {
      "./sales-command": sales,
      "./whatsapp-customer-events": events,
      "./erpnext-stock": {
        stockRequest: async (_, path, params) => {
          requests.push(JSON.parse(params.filters));
          return { data: [path.includes("Payment") ? payment : bill] };
        },
      },
    },
    {},
  );
  const api = customerSource({ company: "test" }, today);
  await api.recent();
  await api.receipts();
  assert.equal(await api.first(bill), true);
  await api.open();
  for (const filters of requests)
    assert.deepEqual(filters.slice(0, 2), [
      ["company", "=", "test"],
      ["docstatus", "=", 1],
    ]);
  assert.ok(requests[1].some((f) => f[2] === "Receive"));
  assert.ok(requests[1].some((f) => f[2] === "Customer"));
  assert.ok(requests[2].some((f) => f[0] === "customer" && f[2] === "A"));
  assert.ok(requests[3].some((f) => f[0] === "outstanding_amount" && f[1] === ">"));
});

test("09:00 Tripoli daily mode only delivers yesterday's combined report once with no demo or live notices", async () => {
  const s = fixture();
  s.env.WHATSAPP_CUSTOMER_ALERTS = "daily";
  s.sales = [bill, { ...bill, name: "S-2", currency: "USD", grand_total: 55 }];
  s.payments = [payment];
  s.open = [timed(31), timed(61), timed(91), timed(92), timed(130)];
  await s.tick(new Date(today + "T06:59:59Z"));
  assert.equal(s.calls, 0);
  await Promise.all([s.tick(morning), s.tick(morning)]);
  await s.tick(new Date(today + "T07:59:59Z"));
  assert.equal(s.events.length, 1);
  assert.equal(s.report.period, "2026-03-30");
  assert.deepEqual(s.report.formats, ["pdf"]);
  assert.equal(s.report.rows.length, 1);
  assert.equal(s.report.rows[0][2], 1);
  assert.match(s.events[0].text, /1,000 LYD .*55 USD/);
  assert.match(s.events[0].text, /400 LYD/);
  assert.doesNotMatch(s.events[0].text, /وهمية/);
  assert.equal(s.report.sections.find((x) => x.title === "بلغت حد المتابعة").rows.length, 4);
  assert.equal(s.report.sections.find((x) => x.title === "شراء مع مديونية سابقة").rows.length, 2);
});
test("daily scope changes, missing data, and Libya year rollover", async () => {
  const s = fixture();
  s.env.WHATSAPP_CUSTOMER_ALERTS = "daily";
  await s.tick(new Date("2027-01-01T08:00:00Z"));
  assert.equal(s.calls, 0);
  s.missing = true;
  await s.tick(new Date("2027-01-01T07:00:00Z"));
  assert.equal(s.report.period, "2026-12-31");
  assert.match(s.events[0].text, /بيانات جزئية/);
  assert.doesNotMatch(s.events[0].text, /فوق 90/);
  s.sales = [bill];
  s.revoke = true;
  await assert.rejects(s.tick(morning), /destination unavailable/);
  assert.equal(s.events.length, 1);
});
test("ERP daily queries read posted transactions for one day and reconstruct outstanding at report date", async () => {
  const row = {
    party: "A",
    voucher_type: "Sales Invoice",
    voucher_no: "S-1",
    posting_date: today,
    currency: "LYD",
    outstanding: 345,
  };
  const requests = [];
  const source = load(
    "customer-source",
    {
      "./sales-command": sales,
      "./whatsapp-customer-events": events,
      "./erpnext-stock": {
        stockRequest: async (_, path, params) => {
          requests.push(JSON.parse(params.filters));
          if (params.report_name)
            return {
              message: {
                result: [row, { ...row, outstanding: 55 }, { ...row, voucher_type: "Payment Entry" }],
              },
            };
          return { data: [path.includes("Payment") ? payment : bill] };
        },
      },
    },
    {},
  );
  const c = { company: "demo" };
  const api = source.customerSource(c, today);
  const [sale] = await api.posted();
  await api.receipts(true);
  assert.ok(!("outstanding_amount" in sale));
  const [open] = await source.closingInvoices(c, today);
  assert.equal(open.outstanding_amount, 400);
  assert.equal(requests[2].report_date, today);
  assert.ok(requests[0].some((f) => f[0] === "posting_date" && f[1] === "=" && f[2] === today));
  assert.ok(requests[1].some((f) => f[0] === "posting_date" && f[1] === ">=" && f[2] === today));
});

test("explicit daily preview is real, scoped, atomic, and leaves the scheduled key available", async () => {
  const s = fixture();
  s.env.WHATSAPP_CUSTOMER_ALERTS = "daily";
  const key = "customer-alert:v1:preview:2026-03-30";
  const request = {
    id: key,
    message_id: key,
    sender: s.account.phone,
    report_key: "customer_preview",
    status: "received",
    send_status: "not_sent",
  };
  s.history.set(key, request);
  await Promise.all([s.tick(), s.tick()]);
  await s.tick();
  assert.equal(s.events.length, 1);
  assert.match(s.events[0].text, /تجربة ببيانات حقيقية/);
  assert.equal(s.report.period, "2026-03-30");
  assert.equal(request.send_status, "sent");
  await s.tick(morning);
  assert.equal(s.events.length, 2);
  assert.doesNotMatch(s.events[1].text, /تجربة/);
});
test("one authorized recovery leaves the interrupted preview and morning report independent", async () => {
  const s = fixture();
  s.env.WHATSAPP_CUSTOMER_ALERTS = "daily";
  const key = "customer-alert:v1:preview:2026-03-30";
  const original = {
    id: key,
    message_id: key,
    sender: s.account.phone,
    report_key: "customer_preview",
    status: "received",
    send_status: "sending",
  };
  s.history.set(key, original);
  await s.tick();
  assert.equal(s.events.length, 0);
  const id = key + ":recovery";
  const retry = { ...original, id, message_id: id, send_status: "not_sent" };
  s.history.set(id, retry);
  await Promise.all([s.tick(), s.tick()]);
  await s.tick();
  assert.equal(s.events.length, 1);
  assert.equal(original.send_status, "sending");
  assert.equal(retry.send_status, "sent");
  await s.tick(morning);
  assert.equal(s.events.length, 2);
});
test("light preview expires after Dec 28 and never reclaims the two interrupted attempts", async () => {
  for (const day of ["2026-12-28", "2026-12-29"]) {
    const s = fixture(day);
    s.env.WHATSAPP_CUSTOMER_ALERTS = "daily";
    const base = "customer-alert:v1:preview:" + sales.shift(day, -1);
    for (const suffix of ["", ":recovery", ":light-b39f107"]) {
      const id = base + suffix;
      s.history.set(id, { id, message_id: id, sender: s.account.phone, report_key: "customer_preview",
        status: "received", send_status: suffix === ":light-b39f107" ? "not_sent" : "sending" });
    }
    await Promise.all([s.tick(early), s.tick(early)]);
    await s.tick(early);
    assert.equal(s.events.length, day === "2026-12-28" ? 1 : 0);
    for (const suffix of ["", ":recovery"]) assert.equal(s.history.get(base + suffix).send_status, "sending");
  }
});
test("preview ignores other senders, old dates and failed claims", async () => {
  const s = fixture();
  s.env.WHATSAPP_CUSTOMER_ALERTS = "daily";
  const key = "customer-alert:v1:preview:2026-03-30";
  const req = {
    id: key,
    message_id: key,
    sender: "+10000000002",
    report_key: "customer_preview",
    status: "received",
    send_status: "not_sent",
  };
  s.history.set(key, req);
  await s.tick();
  req.sender = s.account.phone;
  req.message_id = "customer-alert:v1:preview:2026-03-29";
  await s.tick();
  assert.equal(s.calls, 0);
  req.message_id = key;
  s.fail = true;
  await assert.rejects(s.tick());
  assert.equal(req.send_status, "failed");
  await s.tick();
  assert.equal(s.events.length, 1);
});

test("daily follow-up includes exact milestones only and excludes settled and historical invoices", async () => {
  const s = fixture();
  s.env.WHATSAPP_CUSTOMER_ALERTS = "daily";
  s.open = [
    ...[29, 30, 31, 59, 60, 61, 89, 90, 91, 92].map((d) => timed(d + 1)),
    { ...timed(31), name: "paid", outstanding_amount: 0 },
    { ...timed(31), name: "other", party_account_currency: "USD" },
  ];
  await s.tick(morning);
  assert.deepEqual(
    s.report.sections[0].rows.map((r) => r[4]),
    [30, 30, 60, 90, 91],
  );
  assert.equal(s.report.rows[0][5], 5);
  assert.match(s.events[0].text, /600 LYD .*600 USD/);
  assert.equal(s.report.sections.length, 1);
});

test("3500 old invoices do not enter the report or hide prior debt on a new sale", async () => {
  const s = fixture();
  s.env.WHATSAPP_CUSTOMER_ALERTS = "daily";
  s.open = Array.from({ length: 3500 }, (_, i) => ({
    ...timed(100),
    name: "old-" + i,
    customer_name: "Hidden",
  }));
  s.sales = [bill];
  await s.tick(morning);
  assert.equal(s.report.rows[0][5], 0);
  assert.equal(s.report.sections.find((x) => x.title === "شراء مع مديونية سابقة").rows.length, 1);
  assert.doesNotMatch(JSON.stringify(s.report), /old-|Hidden|2,100,000/);
  assert.doesNotMatch(s.events[0].text, /Hidden|2,100,000/);
});

test("same-day balance is not previous debt and all milestone names survive pagination", async () => {
  const s = fixture();
  s.env.WHATSAPP_CUSTOMER_ALERTS = "daily";
  s.sales = [bill];
  s.open = [
    { ...bill, posting_date: sales.shift(today, -1) },
    ...Array.from({ length: 205 }, (_, i) => ({
      ...timed(61),
      customer: String(i),
      name: "A-" + i,
      customer_name: "Customer " + i,
    })),
  ];
  await s.tick(morning);
  const rows = s.report.sections.filter((x) => x.title.startsWith("بلغت حد")).flatMap((x) => x.rows);
  assert.equal(new Set(rows.map((r) => r[0])).size, 205);
  assert.ok(!s.report.sections.some((x) => x.title === "شراء مع مديونية سابقة"));
  assert.equal(s.report.sections.find((x) => x.title === "أول شراء في الفرع").rows[0][4], "600 LYD");
});

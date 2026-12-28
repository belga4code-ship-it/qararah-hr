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
function fixture() {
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
          return {
            eq: (_, id) => {
              Object.assign(state.history.get(id), data);
              return {};
            },
          };
        },
      };
    },
  };
  const worker = load(
    "customer-alerts",
    {
      "node:crypto": crypto,
      "./supabase/admin": { createAdminClient: () => db },
      "./whatsapp-owner": {
        customerTrialRecipient: (phone, id) => phone === "+10000000001" && id === "target",
      },
      "./whatsapp-report-policy": policy,
      "./whatsapp-customer-events": events,
      "./sales-command": sales,
      "./rep-performance": { approvedCustomerGroups: () => ({ X: "rep" }) },
      "./qararah-exchange": { tripoliDate: () => today },
      "./whatsapp-qr-runtime": {
        qrStatus: () => ({ status: "connected" }),
        sendQrReport: async (phone, text) => {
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

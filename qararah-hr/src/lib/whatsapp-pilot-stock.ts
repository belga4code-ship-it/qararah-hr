import "server-only";
import { branchConnections, type ErpConnection } from "./erpnext-sales";
import { stockRequest } from "./erpnext-stock";
import { branchOptions, toWesternDigits } from "./whatsapp-branch-dialogue-policy";
import { amount, shift } from "./sales-command";

export type Product = {
  code: string;
  name: string;
  group: string;
  unit: string;
  ids: string[];
  availableIds: string[];
  // Search snapshot only. Selection always reads Stock Balance again.
  quantities?: Record<string, number>;
};
type Row = Record<string, unknown>;
const fmt = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 3 });
const clean = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const words = (s: string) =>
  toWesternDigits(s)
    .toLowerCase()
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[\u064B-\u065Fـ]/g, "")
    .replace(/[^\p{L}\p{N}.]+/gu, " ")
    .trim();
// ERP item groups are authoritative. Codes overlap across groups and branches.
export const stockCategories = [
  ["marble", "🪨 ألواح رخام", ["الواح رخام", "الواح الرخام"]],
  ["granite", "🪨 ألواح جرانيت", ["الواح جرانيت", "الواح الجرانيت"]],
  ["quartz", "💎 ألواح كوارتز", ["الواح كوارتز", "الواح الكوارتز"]],
  [
    "tiles",
    "🔲 ترابيع وأرضيات",
    [
      "ترابيع وارضيات",
      "ترابيع",
      "الترابيع",
      "تربيعات",
      "التربيعات",
      "تربيع",
      "التربيع",
      "ارضيات",
      "الارضيات",
    ],
  ],
  ["stairs", "🪜 دروج", ["دروج", "الدروج", "درج", "الدرج", "سلالم"]],
  [
    "mirrors",
    "📐 مرايا الدروج",
    ["مرايا الدروج", "مرايا الدرج", "مرايا درج", "مرايات درج", "مرايا", "مرايات", "المرايا", "المرايات"],
  ],
  ["strips", "▤ شرائح", ["شرائح", "الشرائح"]],
  ["all", "🔍 البحث في الكل", ["البحث في الكل"]],
] as const;
export type StockCategory = (typeof stockCategories)[number][0];
export function stockQuery(text: string) {
  for (const [category, , aliases] of stockCategories) {
    for (const alias of aliases) {
      if (text === alias || text.startsWith(alias + " "))
        return { category, query: text.slice(alias.length).trim() };
    }
  }
  return { category: undefined, query: text };
}
function commercialGroup(group: string, name: string): StockCategory | null {
  const g = words(group);
  if (!g || /(?:^| )(?:ال)?(?:قص|خدمات|خدمه|تشغيل|تشغيليه|غيار|صيانه)(?: |$)/.test(g)) return null;
  if (g.includes("الدرج والمرايا") || g.includes("الدرج و المرايا")) {
    const item = words(name);
    if (/^(?:ال)?مراي/.test(item)) return "mirrors";
    if (/^(?:ال)?درج/.test(item)) return "stairs";
    return "all";
  }
  if (g.includes("الدرج")) return "stairs";
  if (g.includes("مرايا") || g.includes("مرايات")) {
    return "mirrors";
  }
  const type = stockQuery(g.replace(/^مجموعه /, "")).category;
  return type ?? "all";
}
const synonyms = [
  ["داني", "دانى", "داينو", "دينو", "dino", "dani", "dany", "danny"],
  ["رويال", "ريال", "royale", "royal"],
];
function tokens(s: string) {
  s = s.replace(/داني\s*و\s*ريال/g, "داني رويال");
  for (const group of synonyms)
    for (const spelling of group) s = s.replaceAll(spelling, " " + group[0] + " ");
  return words(s).split(/ +/).filter(Boolean);
}
function searchText(value: string) {
  return words(
    toWesternDigits(value)
      .replace(/(\d)\s*(?:[xX×*]|في|فى)\s*(?=\d)/g, "$1 ")
      .replace(/(\d)[٫,،](?=\d)/g, "$1."),
  );
}
function matchesItem(parts: string[], name: string, code: string) {
  const item = tokens(searchText(name)).join(" ");
  const haystack = item + " " + words(code);
  const dimensions = parts.filter((p) => /^\d+(?:\.\d+)?$/.test(p));
  // A 60x60 query needs two occurrences in the name. The SKU cannot supply one side.
  const numbers: string[] = (dimensions.length > 1 ? item : haystack).match(/\d+(?:\.\d+)?/g) ?? [];
  for (const part of dimensions) {
    const index = numbers.indexOf(part);
    if (index < 0) return false;
    numbers.splice(index, 1);
  }
  return parts.every((p) => dimensions.includes(p) || haystack.includes(p));
}
function identity(p: Product) {
  return JSON.stringify([p.code, p.name, p.unit, p.group]);
}
const label = (id: string) => branchOptions.find((b) => b.id === id)?.label ?? id;
async function run<T>(ids: string[], work: (c: ErpConnection, timeout: () => number) => Promise<T>) {
  const configs = await branchConnections();
  const deadline = Date.now() + 55000;
  const timeout = () => {
    const left = deadline - Date.now();
    if (left <= 0) throw Error("deadline");
    return Math.min(left, 15000);
  };
  const results = ids.map((id) => ({ id, value: null as T | null }));
  const queue = results.values();
  async function worker() {
    for (const r of queue) {
      const config = configs.find((c) => c.id === r.id);
      if (!config?.company || !config.url || !config.key || !config.secret) continue;
      try {
        r.value = await work(config, timeout);
      } catch {
        /* Missing data is never a zero balance. */
      }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  return results;
}
// Use the same company-scoped stock report for discovery and selection.
// ERP versions differ in how they interpret an item_code filter.
async function branchStock(c: ErpConnection, today: string, timeout: () => number) {
  const response = await stockRequest(
    c,
    "/api/method/frappe.desk.query_report.run",
    {
      report_name: "Stock Balance",
      ignore_prepared_report: "1",
      filters: JSON.stringify({ company: c.company, from_date: today, to_date: today }),
    },
    timeout(),
  );
  return rows(response?.message?.result);
}
// One balance report per matching branch, before ranking or paging results.
async function availableCodes(c: ErpConnection, matches: Product[], today: string, timeout: () => number) {
  const positive = new Map<string, number>();
  if (!matches.length) return { positive, incomplete: false };
  const units = new Map(matches.map((p) => [p.code, p.unit]));
  const invalid = new Set<string>();
  const totals = new Map<string, number>();
  try {
    for (const row of await branchStock(c, today, timeout)) {
      const code = clean(row.item_code);
      if (!units.has(code)) continue;
      try {
        if (!clean(row.warehouse) || (row.stock_uom && row.stock_uom !== units.get(code)))
          throw Error("unit");
        totals.set(code, (totals.get(code) ?? 0) + amount(row.bal_qty));
      } catch {
        invalid.add(code);
      }
    }
  } catch {
    return { positive, incomplete: true };
  }
  for (const [code, qty] of totals) {
    if (!invalid.has(code) && Number(qty.toFixed(3)) > 0) positive.set(code, qty);
  }
  return { positive, incomplete: invalid.size > 0 };
}

export async function searchProducts(
  ids: string[],
  query: string,
  category: StockCategory | undefined,
  today: string,
) {
  category ??= "all";
  const parts = tokens(searchText(query));
  if (!parts.length || parts.join("").length < 2) return { products: [], warning: "اكتب اسم أو كود أوضح." };
  const anchor = parts.reduce((a, b) => (a.length >= b.length ? a : b));
  const terms = new Set(
    synonyms.find((group) => group[0] === anchor) ?? [
      anchor,
      anchor.replace(/ه$/, "ة"),
      anchor.replace(/ي$/, "ى"),
      anchor.replace(/^ا/, "أ"),
    ],
  );
  const result = await run(ids, async (c, timeout) => {
    const or_filters = [...terms].flatMap((t) =>
      ["item_code", "item_name"].map((field) => [field, "like", "%" + t + "%"]),
    );
    const matches: Product[] = [];
    let limited = true;
    let offset = 0;
    for (let i = 0; i < 6; i++) {
      const res = await stockRequest(
        c,
        "/api/resource/Item",
        {
          fields: '["item_code","item_name","stock_uom","item_group"]',
          filters: JSON.stringify([
            ["disabled", "=", 0],
            ["is_stock_item", "=", 1],
          ]),
          or_filters: JSON.stringify(or_filters),
          order_by: "item_code asc",
          limit_page_length: "100",
          limit_start: String(offset),
        },
        timeout(),
      );
      if (!Array.isArray(res?.data)) throw Error("items");
      if (!res.data.length) {
        limited = false;
        break;
      }
      for (const row of res.data) {
        const code = clean(row.item_code),
          name = clean(row.item_name),
          unit = clean(row.stock_uom);
        if (!code || !name || !unit) throw Error("invalid");
        const group = clean(row.item_group);
        if (!group) throw Error("missing group");
        const kind = commercialGroup(group, name);
        if (!kind || (category !== "all" && kind !== category)) continue;
        if (words(code) === words(query) || matchesItem(parts, name, code))
          matches.push({ code, name, unit, group, ids: [c.id], availableIds: [] });
      }
      offset += res.data.length;
    }
    const { positive, incomplete } = await availableCodes(c, matches, today, timeout);
    for (const item of matches) {
      const qty = positive.get(item.code);
      if (qty === undefined) continue;
      item.availableIds.push(c.id);
      item.quantities = { [c.id]: qty };
    }
    return { matches, limited: limited || incomplete };
  });
  const products = new Map<string, Product>();
  const missing: string[] = [];
  for (const { id, value } of result) {
    if (!value || value.limited) missing.push(label(id));
    for (const item of value?.matches ?? []) {
      const key = identity(item),
        existing = products.get(key);
      if (!existing) products.set(key, item);
      else if (!existing.ids.includes(id)) {
        existing.ids.push(id);
        existing.availableIds.push(...item.availableIds);
        existing.quantities = { ...existing.quantities, ...item.quantities };
      }
    }
  }
  const sorted = [...products.values()]
    .filter((item) => item.availableIds.length)
    .sort(
      (a, b) =>
        Number(words(b.code) === words(query)) - Number(words(a.code) === words(query)) ||
        a.name.localeCompare(b.name, "ar") ||
        a.code.localeCompare(b.code),
    );
  const conflict = new Set(sorted.map((item) => item.code)).size !== sorted.length;
  const warning = [
    conflict ? "⚠️ فيه كود بتسجيلات مختلفة. راجع الاسم والفرع قبل الاختيار." : "",
    missing.length ? "⚠️ بحث غير مكتمل في " + missing.join("، ") : "",
    sorted.length > 90 ? "أول 90 نتيجة فقط. زيد المقاس أو الكود." : "",
  ]
    .filter(Boolean)
    .join("\n");
  return { products: sorted.slice(0, 90), warning };
}
function rows(value: unknown): Row[] {
  if (!Array.isArray(value)) throw Error("report");
  return value;
}
export async function productReport(
  product: Product,
  scope: string[],
  today: string,
  mode: "balance" | "warehouses" | "movement" | "prices" | "lastSale" | "sixSales",
  card?: {
    sales: string[];
    record: (id: string, qty: number | null, sold: number | null, price: string | null) => void;
  },
) {
  const { code, unit, name } = product;
  const first = today.slice(0, 8) + "01",
    end = shift(first, -1),
    start = end.slice(0, 8) + "01";
  const priorEnd = start.slice(0, 8) + (today.slice(8) < end.slice(8) ? today.slice(8) : end.slice(8));
  const result = await run(product.ids, async (c, timeout) => {
    const request = (path: string, params: Record<string, string>) =>
      stockRequest(c, path, params, timeout());
    const report = async (report_name: string, from_date: string) =>
      rows(
        (
          await request("/api/method/frappe.desk.query_report.run", {
            report_name,
            ignore_prepared_report: "1",
            filters: JSON.stringify({
              company: c.company,
              from_date,
              to_date: today,
              item_code: code,
              ...(report_name === "Stock Balance" ? { include_zero_stock_items: 1 } : {}),
            }),
          })
        )?.message?.result,
      ).filter((row) => row.item_code === code);
    if (mode === "lastSale") {
      const sale = rows(
        (
          await request("/api/resource/Sales%20Invoice", {
            fields: JSON.stringify(["posting_date", "items.item_code"]),
            filters: JSON.stringify([
              ["company", "=", c.company],
              ["docstatus", "=", 1],
              ["is_return", "=", 0],
              ["posting_date", "<=", today],
              ["Sales Invoice Item", "item_code", "=", code],
              ["Sales Invoice Item", "stock_qty", ">", 0],
            ]),
            order_by: "posting_date desc",
            limit_page_length: "1",
          })
        )?.data,
      );
      if (!sale.length) return { qty: null, text: "ما فيش بيع مسجل" };
      const date = clean(sale[0].posting_date);
      if (!/^\d{4}-\d\d-\d\d$/.test(date) || date > today || sale[0].item_code !== code) throw Error("sale");
      return { qty: null, text: date };
    }
    if (mode === "sixSales") {
      const date = new Date(first + "T00:00:00Z");
      date.setUTCMonth(date.getUTCMonth() - 5);
      const from = date.toISOString().slice(0, 10);
      const months = new Map<string, number>();
      for (let i = 0; i < 6; i++) {
        months.set(date.toISOString().slice(0, 7), 0);
        date.setUTCMonth(date.getUTCMonth() + 1);
      }
      const sales = await report("Item-wise Sales Register", from);
      for (const row of sales) {
        const when = clean(row.posting_date),
          key = when.slice(0, 7);
        if (
          !months.has(key) ||
          !/^\d{4}-\d\d-\d\d$/.test(when) ||
          when < from ||
          when > today ||
          (row.stock_uom && row.stock_uom !== unit)
        )
          throw Error("month");
        months.set(key, months.get(key)! + amount(row.stock_qty));
      }
      return {
        qty: null,
        text: "\n" + [...months].map(([m, n]) => m + " · " + fmt(n) + " " + unit).join("\n"),
      };
    }
    const readPrice = async () => {
      const list = clean(
        (await request("/api/resource/Selling%20Settings/Selling%20Settings", {}))?.data?.selling_price_list,
      );
      if (!list) throw Error("list");
      const prices = rows(
        (
          await request("/api/resource/Item%20Price", {
            fields:
              '["item_code","price_list","price_list_rate","uom","currency","valid_from","valid_upto","customer","packing_unit"]',
            filters: JSON.stringify([
              ["item_code", "=", code],
              ["selling", "=", 1],
              ["price_list", "=", list],
            ]),
            limit_page_length: "100",
            order_by: "valid_from desc, modified desc",
          })
        )?.data,
      );
      const price = prices.find(
        (r) =>
          r.item_code === code &&
          r.price_list === list &&
          !r.customer &&
          Number(r.packing_unit ?? 0) <= 1 &&
          (!r.uom || r.uom === unit) &&
          (!r.valid_from || String(r.valid_from) <= today) &&
          (!r.valid_upto || String(r.valid_upto) >= today),
      );
      if (!price || !clean(price.currency) || amount(price.price_list_rate) < 0)
        return { text: "ما فيش سعر عام مؤكد للوحدة", qty: null };
      return {
        text: fmt(amount(price.price_list_rate)) + " " + price.currency + " / " + unit + " · " + list,
        qty: null,
        rate: fmt(amount(price.price_list_rate)) + " " + price.currency,
      };
    };
    if (mode === "prices") return readPrice();
    // Re-read after a selection. Only ask for zero-balance rows if absent.
    const currentStock = await branchStock(c, today, timeout);
    let stock = currentStock.filter((row) => clean(row.item_code) === code);
    if (!stock.length) stock = await report("Stock Balance", today);
    if (!stock.length) throw Error("no balance");
    const warehouses = new Map<string, number>();
    for (const r of stock) {
      const warehouse = clean(r.warehouse);
      if (!warehouse || (r.stock_uom && r.stock_uom !== unit)) throw Error("unit");
      warehouses.set(warehouse, (warehouses.get(warehouse) ?? 0) + amount(r.bal_qty));
    }
    const qty = [...warehouses.values()].reduce((a, b) => a + b, 0);
    const text = fmt(qty) + " " + unit + (qty === 0 ? " · رصيد صفري" : qty < 0 ? " ⚠️ رصيد سالب" : "");
    if (mode === "warehouses")
      return {
        qty,
        text:
          text + "\n" + [...warehouses].map(([w, n]) => "  " + w + " · " + fmt(n) + " " + unit).join("\n"),
      };
    if (mode === "balance") {
      if (!card) return { qty, text };
      const monthSales = async () => {
        if (!card.sales.includes(c.id)) return null;
        const rows = await report("Item-wise Sales Register", first);
        let sold = 0;
        for (const r of rows) {
          const date = clean(r.posting_date);
          if (
            !/^\d{4}-\d\d-\d\d$/.test(date) ||
            date < first ||
            date > today ||
            (r.stock_uom && r.stock_uom !== unit)
          )
            throw Error("sales");
          sold += amount(r.stock_qty);
        }
        return sold;
      };
      const [sold, price] = await Promise.all([
        monthSales().catch(() => null),
        readPrice().catch(() => null),
      ]);
      return { qty, text, sold, rate: price?.rate ?? null };
    }
    const sales = await report("Item-wise Sales Register", start);
    let current = 0,
      previous = 0,
      full = 0;
    for (const r of sales) {
      const date = clean(r.posting_date);
      if (
        !/^\d{4}-\d\d-\d\d$/.test(date) ||
        date < start ||
        date > today ||
        (r.stock_uom && r.stock_uom !== unit)
      )
        throw Error("sales");
      const sold = amount(r.stock_qty);
      if (date >= first) current += sold;
      else {
        full += sold;
        if (date <= priorEnd) previous += sold;
      }
    }
    const change = previous > 0 ? " · التغيّر " + fmt(((current - previous) * 100) / previous) + "%" : "";
    return {
      qty,
      text:
        text +
        "\nصافي البيع " +
        fmt(current) +
        " مقابل " +
        fmt(previous) +
        " " +
        unit +
        change +
        (full > 0 && qty >= 0 ? "\nتغطية تقديرية " + fmt(qty / full) + " شهر" : ""),
    };
  });
  const titles = {
    balance: "الرصيد",
    warehouses: "حسب المخزن",
    movement: "حركة الصنف",
    prices: "سعر البيع العام",
    sixSales: "صافي مبيعات 6 شهور · الشهر الحالي لليوم",
    lastSale: "آخر فاتورة بيع معتمدة",
  };
  const lines = ["*" + titles[mode] + " · " + name + "*", "#" + code + " · " + today];
  if (mode === "movement")
    lines.push(
      first +
        " – " +
        today +
        " مقابل " +
        start +
        " – " +
        priorEnd +
        "\nالتغطية حسب صافي بيع الشهر السابق الكامل.",
    );
  let total = 0,
    count = 0;
  for (const id of scope) {
    const found = result.find((r) => r.id === id);
    const balance = found?.value;
    if (card)
      card.record(
        id,
        balance?.qty ?? null,
        balance && "sold" in balance ? (balance.sold ?? null) : null,
        balance?.rate ?? null,
      );
    if (!found) {
      lines.push("⚪ " + label(id) + " · ما تأكدناش من نفس الصنف");
      continue;
    }
    const v = found.value;
    lines.push((v ? "📍 " : "⚠️ ") + label(id) + " · " + (v?.text ?? "البيانات مش متاحة"));
    if (v && v.qty !== null) {
      total += v.qty;
      count++;
    }
  }
  if (count)
    lines.push(
      "*إجمالي الرصيد " + fmt(total) + " " + unit + "* · " + count + " من " + scope.length + " فروع",
    );
  return lines.join("\n\n");
}

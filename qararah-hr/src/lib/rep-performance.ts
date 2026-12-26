import type { CollectionGroupRow } from "./customer-group-collections";

// All money is in the branch company's base currency.
export type TeamLine = { person: string; percent: number };
export type RepSettings = { groups?: Record<string, string>; targets?: Record<string, Record<string, number>> };
export type Bill = {
  id: string;
  date: string;
  customer: string;
  group: string;
  net: number;
  returned: boolean;
  original: string;
  discount: number | null;
  team: TeamLine[] | null;
};
export type RepCollections = { byRep: Map<string, number>; unassigned: number };
export type Inputs = {
  month: string;
  bills: Bill[];
  references: Bill[];
  collections: RepCollections | null;
  ledgerPayments: Map<string, number> | null;
  debts: Map<string, number> | null;
  profits: Map<string, number> | null;
  existing: Set<string> | null;
  settings: RepSettings;
};
// Exact customer-group names observed in ERPNext and approved as person-named groups.
// Historical labels require explicit approval. Keep year suffixes distinct.
const namedCustomerGroups: Record<string, readonly string[]> = {
  gr: ["أديب عوض الهوني GR", "فوزي لودي GR", "عبدالله ابوزقية GR"],
  enbaak: ["معتز ثابت", "احمد اسماعيل", "يوسف بالقاسم"],
  tameer: ["TR احمد خليفة", "أحمد الحراري", "TR محمد فوزي", "خالد سليم", "حسام جمال", "فوزي الكرشيني"],
  sabaa: ["احمد ابوزقية", "محمد طلوز", "مالك", "اسماعيل الغول", "محمد الشبة", "محمد الزطريني", "رمزي الغزال", "عبدالله مالك", "محمد الترهوني", "خليفه عمار"],
  ain_zara: ["الصديق الزنيتي", "محمد عمران", "حمزة برباش", "جمعة جويلي", "واصف الجربي"],
  wadi_al_rabee: [
    "حسين المسلاتي", "مجموعة نبيل العلاقي", "مجموعة نجمي 2022", "مجموعة محمد سلامة",
    "مجموعة ربيع 2021", "مجموعة أحمد عبدالستار", "مجموعة عملاء سفيان", "مجموعة صلاح البوعيشى",
  ],
};
export function approvedCustomerGroups(branch: string): Record<string, string> {
  return Object.fromEntries((namedCustomerGroups[branch] ?? []).map(name => [
    name, branch === "wadi_al_rabee" ? name.replace(/^مجموعة (?:عملاء )?/, "") : name,
  ]));
}
export function repCustomerAccounts(
  report: { rows: CollectionGroupRow[]; receiptsAvailable: boolean },
  groups: Record<string, string>,
  currency: string,
) {
  const persons = [...new Set(Object.values(groups))];
  const debts = new Map<string, number>(persons.map(person => [person, 0]));
  const ledgerPayments = new Map(debts);
  const collections = report.receiptsAvailable ? { byRep: new Map(debts), unassigned: 0 } : null;
  let otherCurrencies = false;
  let unassignedDebt = false;
  for (const row of report.rows) {
    if (row.currency.toUpperCase() !== currency) {
      otherCurrencies = true;
      continue;
    }
    const person = Object.hasOwn(groups, row.group) ? groups[row.group] : null;
    if (!person) {
      unassignedDebt ||= row.closingDebt > 0;
      if (collections) collections.unassigned += row.totalCashReceived ?? 0;
      continue;
    }
    const ledgerPaid = row.months.reduce((total, period) => total + period.ledgerPaid, 0);
    debts.set(person, debts.get(person)! + row.closingDebt);
    ledgerPayments.set(person, ledgerPayments.get(person)! + ledgerPaid);
    if (collections) collections.byRep.set(person, collections.byRep.get(person)! + (row.totalCashReceived ?? 0));
  }
  return { collections, ledgerPayments, debts, otherCurrencies, unassignedDebt };
}
export function monthRange(month: string, today: string) {
  if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(month) || month > today.slice(0, 7)) throw Error("Invalid month");
  const start = month + "-01";
  const end = (year: number, monthIndex: number) =>
    new Date(Date.UTC(year, monthIndex, 0)).toISOString().slice(0, 10);
  const [y, m] = month.split("-").map(Number);
  const to = month === today.slice(0, 7) ? today : end(y, m);
  const last = end(y, m - 1);
  const prev = last.slice(0, 7);
  return {
    from: start,
    to,
    previousFrom: prev + "-01",
    previousTo: to === end(y, m) ? last : prev + "-" + (last.slice(-2) < to.slice(-2) ? last : to).slice(-2),
  };
}
export function amount(v: unknown) {
  if ((typeof v !== "number" && typeof v !== "string") || String(v).trim() === "" || !Number.isFinite(Number(v)))
    return null;
  return Number(v);
}
export function allocation(bill: Bill, lookup: Map<string, Bill>, settings: RepSettings) {
  let source = bill;
  let via: "team" | "original" | "group" = "team";
  if (bill.team?.length === 0 && bill.returned && bill.original) {
    const original = lookup.get(bill.original);
    if (!original || original.returned || original.customer !== bill.customer) return null;
    source = original;
    via = "original";
  }
  const team = source.team;
  if (!team) return null;
  if (!team.length) {
    const group = source.group;
    const person =
      group && settings.groups && Object.hasOwn(settings.groups, group) ? settings.groups[group] : null;
    return typeof person === "string" && person.trim()
      ? { via: "group" as const, lines: [{ person: person.trim(), percent: 100 }] }
      : null;
  }
  const people = new Set(team.map((row) => row.person));
  const total = team.reduce((n, row) => n + row.percent, 0);
  if (
    people.size !== team.length ||
    team.some(
      (row) => !row.person.trim() || !Number.isFinite(row.percent) || row.percent <= 0 || row.percent > 100,
    ) ||
    Math.abs(total - 100) > 0.001
  )
    return null;
  return { via, lines: team.map((r) => ({ ...r, percent: (r.percent * 100) / total })) };
}
function bucket(person: string) {
  return {
    person,
    sales: 0,
    prior: 0,
    count: 0,
    returns: 0,
    returnCount: 0,
    discount: 0 as number | null,
    profit: 0 as number | null,
    customers: new Set<string>(),
    fresh: new Set<string>(),
  };
}
function add(current: number | null, value: number | null | undefined, fraction: number) {
  return current === null || value == null ? null : current + value * fraction;
}
export function performance(input: Inputs) {
  const { bills, month, settings, profits, existing, collections, ledgerPayments, debts } = input;
  const lookup = new Map([...input.references, ...bills].map((b) => [b.id, b]));
  if (new Set(bills.map((b) => b.id)).size !== bills.length) throw Error("Duplicate invoices");
  const people = new Map<string, ReturnType<typeof bucket>>();
  const get = (name: string) => {
    if (!people.has(name)) people.set(name, bucket(name));
    return people.get(name)!;
  };
  const audit = {
    count: 0,
    linked: 0,
    team: 0,
    original: 0,
    group: 0,
    shared: 0,
    invalid: 0,
    missing: 0,
    total: 0,
    unassigned: 0,
    priorMissing: 0,
    unassignedReceipts: collections?.unassigned ?? null,
    groups: [] as string[],
  };
  const groups = new Set<string>();
  for (const bill of bills) {
    const current = bill.date.slice(0, 7) === month;
    const link = allocation(bill, lookup, settings);
    if (current) {
      audit.count++;
      audit.total += bill.net;
      if (link) {
        audit.linked++;
        audit[link.via]++;
        if (link.lines.length > 1) audit.shared++;
      } else {
        audit.unassigned += bill.net;
        if (bill.team?.length === 0) {
          audit.missing++;
          if (bill.group) groups.add(bill.group);
        } else audit.invalid++;
      }
    } else if (!link) audit.priorMissing++;
    if (!link) continue;
    for (const line of link.lines) {
      const rep = get(line.person),
        share = line.percent / 100;
      if (!current) {
        rep.prior += bill.net * share;
        continue;
      }
      rep.sales += bill.net * share;
      rep.profit = add(rep.profit, profits?.get(bill.id), share);
      if (bill.returned) {
        rep.returns += Math.abs(bill.net) * share;
        rep.returnCount++;
      } else {
        rep.count++;
        rep.customers.add(bill.customer);
        if (existing && !existing.has(bill.customer)) rep.fresh.add(bill.customer);
        rep.discount = add(rep.discount, bill.discount, share);
      }
    }
  }
  for (const [name, value] of collections?.byRep ?? []) if (value !== 0) get(name);
  for (const [name, value] of ledgerPayments ?? []) if (value !== 0) get(name);
  audit.groups = [...groups].sort().slice(0, 15);
  for (const [name, balance] of debts ?? []) if (balance > 0) get(name);
  const targets = settings.targets?.[month] ?? {};
  for (const name of Object.keys(targets)) if (name.trim() && Number(targets[name]) > 0) get(name);
  const reps = [...people.values()].map(({ customers, fresh, ...rep }) => {
    const target = Object.hasOwn(targets, rep.person) ? amount(targets[rep.person]) : null;
    const hasSales = rep.count + rep.returnCount > 0;
    return {
      ...rep,
      customers: customers.size,
      fresh: existing ? fresh.size : null,
      paid: collections?.byRep.get(rep.person) ?? null,
      ledgerPaid: ledgerPayments?.get(rep.person) ?? null,
      due: debts?.has(rep.person) ? debts.get(rep.person)! : null,
      profit: profits && hasSales ? rep.profit : null,
      growth:
        rep.prior > 0 && !audit.priorMissing && audit.count === audit.linked
          ? ((rep.sales - rep.prior) / rep.prior) * 100
          : null,
      target: target && target > 0 ? target : null,
      achievement: target && target > 0 ? (rep.sales / target) * 100 : null,
    };
  });
  return { audit, reps: reps.sort((a, b) => b.sales - a.sales) };
}
export type BranchReport = ReturnType<typeof performance> & {
  currency: string | null;
  warnings: string[];
  verified: boolean;
  priorAvailable: boolean;
};
export type Rep = BranchReport["reps"][number];

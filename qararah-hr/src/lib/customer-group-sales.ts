export type CustomerGroupSalesRow = {
  name: string;
  depth: number;
  directSales: number;
  salesWithChildren: number;
  hasChildren: boolean;
};

export function rankCustomerGroupSales(rows: Record<string, string | number | null>[]): CustomerGroupSalesRow[] {
  const groups: Array<CustomerGroupSalesRow & { childSales: number }> = [];
  const parents: Array<CustomerGroupSalesRow & { childSales: number }> = [];
  for (const row of rows) {
    const name = String(row.entity ?? "").trim();
    const depth = Number(row.indent);
    const salesWithChildren = Number(row.total);
    if (!name || row.total == null || !Number.isInteger(depth) || depth < 0 ||
        !Number.isFinite(salesWithChildren)) continue;
    while (parents.length && parents[parents.length - 1].depth >= depth) parents.pop();
    const parent = parents[parents.length - 1];
    if (parent) { parent.childSales += salesWithChildren; parent.hasChildren = true; }
    const group = { name, depth, directSales: 0, salesWithChildren, childSales: 0, hasChildren: false };
    if (depth > 0) groups.push(group);
    parents.push(group);
  }
  return groups.map(group => ({ name: group.name, depth: group.depth,
    directSales: Math.abs(group.salesWithChildren - group.childSales) < 0.000001 ? 0 :
      group.salesWithChildren - group.childSales,
    salesWithChildren: group.salesWithChildren, hasChildren: group.hasChildren }))
    .sort((a, b) => b.directSales - a.directSales || b.salesWithChildren - a.salesWithChildren ||
      a.name.localeCompare(b.name, "ar"));
}

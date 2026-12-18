export const syncDatasets = [
  { id: "sales_items", label: "المبيعات حسب الصنف" },
  { id: "sales_groups", label: "المبيعات حسب مجموعة الصنف" },
  { id: "sales_invoices", label: "رؤوس فواتير البيع" },
  { id: "customer_ledger", label: "أرصدة العملاء" },
  { id: "supplier_ledger", label: "أرصدة الموردين" },
  { id: "stock_balance", label: "رصيد المخزون" },
  { id: "stock_ledger", label: "حركات المخزون التفصيلية" },
  { id: "sales_register", label: "بيع الأصناف والمرتجعات" },
  { id: "gross_profit", label: "الربح الإجمالي" },
] as const;

export type SyncDataset = typeof syncDatasets[number]["id"];
export const isSyncDataset = (value: string): value is SyncDataset => syncDatasets.some(item => item.id === value);

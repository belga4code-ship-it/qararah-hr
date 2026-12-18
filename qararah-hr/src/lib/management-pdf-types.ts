export type ManagementPdfSection = {
  key: string;
  label: string;
  status: "ready" | "failed" | "waiting";
  source: "live" | "cache" | "stale" | null;
  updatedAt: string | null;
  error: string | null;
};

export type ManagementPdfTable = {
  title: string;
  headers: string[];
  rows: string[][];
};

export type ManagementPdfPayload = {
  mode: "summary" | "full";
  branch: string;
  from: string;
  to: string;
  generatedAt: string;
  sections: ManagementPdfSection[];
  kpis: { label: string; value: string; unit: string }[];
  points: string[];
  tables: ManagementPdfTable[];
};

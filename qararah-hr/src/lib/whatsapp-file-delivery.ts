export type FileStage = { generate: string; upload_send: string };
export type FileDelivery = Record<"excel" | "pdf", FileStage>;
export async function deliverIndependentFiles<T>(operations: {
  kinds?: ("excel" | "pdf")[];
  generate: (kind: "excel" | "pdf") => Promise<T>;
  send: (file: T) => Promise<void>;
  record: (delivery: FileDelivery) => Promise<void>;
}) {
  const kinds = operations.kinds ?? ["excel", "pdf"];
  const stage = (kind: "excel" | "pdf") => kinds.includes(kind) ? "pending" : "skipped";
  const delivery: FileDelivery = { excel: { generate: stage("excel"), upload_send: stage("excel") }, pdf: { generate: stage("pdf"), upload_send: stage("pdf") } };
  const errors: Partial<Record<"excel" | "pdf", unknown>> = {};
  for (const kind of ["excel", "pdf"] as const) {
    if (!kinds.includes(kind)) continue;
    try {
      delivery[kind].generate = "running"; await operations.record(delivery);
      const file = await operations.generate(kind);
      delivery[kind].generate = "success"; delivery[kind].upload_send = "running"; await operations.record(delivery);
      await operations.send(file);
      delivery[kind].upload_send = "success"; await operations.record(delivery);
    } catch (error) {
      if (delivery[kind].generate === "running") delivery[kind].generate = "failed";
      else delivery[kind].upload_send = "failed";
      await operations.record(delivery);
      errors[kind] = error;
    }
  }
  return { delivery, errors };
}

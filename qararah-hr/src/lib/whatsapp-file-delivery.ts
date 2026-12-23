export type FileStage = { generate: string; upload_send: string };
export type FileDelivery = Record<"excel" | "pdf", FileStage>;
export async function deliverIndependentFiles<T>(operations: {
  generate: (kind: "excel" | "pdf") => Promise<T>;
  send: (file: T) => Promise<void>;
  record: (delivery: FileDelivery) => Promise<void>;
}) {
  const delivery: FileDelivery = { excel: { generate: "pending", upload_send: "pending" }, pdf: { generate: "pending", upload_send: "pending" } };
  const errors: Partial<Record<"excel" | "pdf", unknown>> = {};
  for (const kind of ["excel", "pdf"] as const) {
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

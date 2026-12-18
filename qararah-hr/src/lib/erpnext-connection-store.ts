import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { createAdminClient } from "./supabase/admin";

export type StoredErpConnection = {
  branch_id: string; server_url: string; company: string;
  encrypted_api_key: string; encrypted_api_secret: string; updated_at: string;
};

const table = "qararah365_erp_connections";

function encryptionKey() {
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!secret) throw new Error("مفتاح Supabase السري غير مهيأ على الخادم.");
  return createHash("sha256").update(`qararah365-erpnext-v1:${secret}`).digest();
}

function encrypt(value: string, branch: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  cipher.setAAD(Buffer.from(branch));
  const bytes = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), bytes.toString("base64url")].join(":");
}

export function decryptErpCredential(value: string, branch: string) {
  const [version, iv, tag, data] = value.split(":");
  if (version !== "v1" || !iv || !tag || !data) throw new Error("بيانات ربط ERPNext المحفوظة غير صالحة.");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64url"));
  decipher.setAAD(Buffer.from(branch));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
}

export async function readStoredErpConnections() {
  const { data, error } = await createAdminClient().from(table)
    .select("branch_id,server_url,company,encrypted_api_key,encrypted_api_secret,updated_at");
  if (error) throw new Error("تعذر قراءة إعدادات ERPNext المحفوظة. تحقق من تطبيق تحديث قاعدة البيانات.");
  return data as StoredErpConnection[];
}

export async function writeStoredErpConnections(values: {
  branch: string; url: string; company: string; key: string; secret: string;
}[]) {
  const rows = values.map(value => ({
    branch_id: value.branch, server_url: value.url, company: value.company,
    encrypted_api_key: encrypt(value.key, value.branch),
    encrypted_api_secret: encrypt(value.secret, value.branch), updated_at: new Date().toISOString(),
  }));
  const { error } = await createAdminClient().from(table).upsert(rows, { onConflict: "branch_id" });
  if (error) throw new Error("تعذر حفظ ربط ERPNext. تحقق من تطبيق تحديث قاعدة البيانات.");
}

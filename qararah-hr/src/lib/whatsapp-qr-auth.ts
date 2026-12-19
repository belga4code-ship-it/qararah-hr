import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { BufferJSON, initAuthCreds, type AuthenticationState, type SignalDataSet, type SignalDataTypeMap } from "@whiskeysockets/baileys";
import { createAdminClient } from "@/lib/supabase/admin";

function key() {
  const value = process.env.WHATSAPP_SESSION_KEY || "";
  const result = Buffer.from(value, "base64");
  if (result.length !== 32) throw new Error("WHATSAPP_SESSION_KEY يجب أن يكون مفتاحًا عشوائيًا بطول 32 بايت مشفرًا Base64.");
  return result;
}

function encrypt(value: unknown) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value, BufferJSON.replacer), "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map(part => part.toString("base64")).join(".");
}

function decrypt<T>(value: string): T {
  const parts = value.split(".");
  if (parts.length !== 3) throw new Error("جلسة واتساب المخزنة غير صالحة.");
  const [iv, tag, data] = parts.map(part => Buffer.from(part, "base64"));
  const decipher = createDecipheriv("aes-256-gcm", key(), iv);
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8"), BufferJSON.reviver) as T;
}

export async function readQrAuthState() {
  const db = createAdminClient();
  key();
  async function read<T>(name: string): Promise<T | null> {
    const { data, error } = await db.from("whatsapp_report_auth").select("ciphertext").eq("name", name).maybeSingle();
    if (error) throw error;
    return data ? decrypt<T>(data.ciphertext) : null;
  }
  async function write(name: string, value: unknown) {
    const { error } = await db.from("whatsapp_report_auth").upsert({ name, ciphertext: encrypt(value), updated_at: new Date().toISOString() });
    if (error) throw error;
  }
  const creds = await read<AuthenticationState["creds"]>("creds") || initAuthCreds();
  const state: AuthenticationState = { creds, keys: {
    async get<T extends keyof SignalDataTypeMap>(type: T, ids: string[]) {
      const output: { [id: string]: SignalDataTypeMap[T] } = {};
      for (const id of ids) {
        const value = await read<SignalDataTypeMap[T]>(`${type}:${id}`);
        if (value) output[id] = value;
      }
      return output;
    },
    async set(data: SignalDataSet) {
      for (const [type, entries] of Object.entries(data)) for (const [id, value] of Object.entries(entries || {})) {
        const name = `${type}:${id}`;
        if (value == null) {
          const { error } = await db.from("whatsapp_report_auth").delete().eq("name", name);
          if (error) throw error;
        } else await write(name, value);
      }
    },
  } };
  return { state, saveCreds: () => write("creds", state.creds) };
}

export async function clearQrAuthState() {
  const { error } = await createAdminClient().from("whatsapp_report_auth").delete().neq("name", "__never__");
  if (error) throw error;
}

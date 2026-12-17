import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { createAdminClient } from "./supabase/admin";
import { QARARAH_REPORT_VIEWER_ID } from "./qararah-report-access";

export const googleDriveScope = "https://www.googleapis.com/auth/drive.file";
const tokenTable = "qararah365_google_drive_auth";
let cachedAccess: { value: string; expiresAt: number } | null = null;

export function googleOauthConfigured() {
  return Boolean(process.env.GOOGLE_DRIVE_OAUTH_CLIENT_ID && process.env.GOOGLE_DRIVE_OAUTH_CLIENT_SECRET &&
    process.env.GOOGLE_DRIVE_ALLOWED_EMAIL);
}

export function googleOauthRedirectUri(requestUrl: string) {
  return process.env.GOOGLE_DRIVE_OAUTH_REDIRECT_URI ||
    new URL("/api/qararah365/google/callback", requestUrl).toString();
}

function encryptionKey() {
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!secret) throw new Error("مفتاح Supabase السري غير مهيأ على الخادم.");
  return createHash("sha256").update(`qararah365-google-drive-v1:${secret}`).digest();
}

function encrypt(value: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  cipher.setAAD(Buffer.from(QARARAH_REPORT_VIEWER_ID));
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(":");
}

function decrypt(value: string) {
  const [version, ivText, tagText, dataText] = value.split(":");
  if (version !== "v1" || !ivText || !tagText || !dataText) throw new Error("صيغة بيانات ربط Google غير صالحة.");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivText, "base64url"));
  decipher.setAAD(Buffer.from(QARARAH_REPORT_VIEWER_ID));
  decipher.setAuthTag(Buffer.from(tagText, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(dataText, "base64url")), decipher.final()]).toString("utf8");
}

async function readConnection() {
  if (!googleOauthConfigured()) return null;
  const { data, error } = await createAdminClient().from(tokenTable)
    .select("encrypted_refresh_token,google_email,connected_at").eq("user_id", QARARAH_REPORT_VIEWER_ID).maybeSingle();
  if (error) throw new Error("تعذر قراءة ربط Google. طبّق تحديث قاعدة البيانات الخاص بالربط.");
  return data as { encrypted_refresh_token: string; google_email: string; connected_at: string } | null;
}

export async function googleOauthStatus() {
  if (!googleOauthConfigured()) return { available: false, connected: false, email: null as string | null };
  const record = await readConnection();
  return { available: true, connected: Boolean(record), email: record?.google_email || null };
}

export async function saveGoogleOauthConnection(refreshToken: string, email: string) {
  if (!googleOauthConfigured()) throw new Error("إعداد Google OAuth غير مكتمل على الخادم.");
  if (!refreshToken || email.toLowerCase() !== process.env.GOOGLE_DRIVE_ALLOWED_EMAIL!.toLowerCase())
    throw new Error("اختر حساب Google المخصص لنسخ قرارة في شاشة الموافقة.");
  const encrypted = encrypt(refreshToken);
  const { error } = await createAdminClient().from(tokenTable).upsert({
    user_id: QARARAH_REPORT_VIEWER_ID, encrypted_refresh_token: encrypted,
    google_email: email, connected_at: new Date().toISOString(),
  }, { onConflict: "user_id" });
  if (error) throw new Error("تعذر حفظ ربط Google. تحقق من تطبيق تحديث قاعدة البيانات.");
  cachedAccess = null;
}

export async function googleOauthAccessToken(): Promise<string | null> {
  const record = await readConnection();
  if (!record) return null;
  if (cachedAccess && cachedAccess.expiresAt > Date.now() + 60000) return cachedAccess.value;
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: decrypt(record.encrypted_refresh_token),
      client_id: process.env.GOOGLE_DRIVE_OAUTH_CLIENT_ID!, client_secret: process.env.GOOGLE_DRIVE_OAUTH_CLIENT_SECRET! }),
    cache: "no-store", signal: AbortSignal.timeout(15000),
  });
  const body = await response.json() as { access_token?: string; expires_in?: number };
  if (!response.ok || !body.access_token) throw new Error("انتهت صلاحية ربط Google Drive. أعد ربط الحساب من الشاشة.");
  cachedAccess = { value: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 };
  return body.access_token;
}

export async function disconnectGoogleOauth() {
  const { error } = await createAdminClient().from(tokenTable).delete().eq("user_id", QARARAH_REPORT_VIEWER_ID);
  if (error) throw new Error("تعذر فصل حساب Google.");
  cachedAccess = null;
}

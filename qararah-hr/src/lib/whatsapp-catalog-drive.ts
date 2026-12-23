import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { googleOauthAccessToken } from "./google-drive-oauth";
import { identifyCatalogFile, type CatalogBranchId, type CatalogColor } from "./whatsapp-catalog-policy";

const api = "https://www.googleapis.com/drive/v3";
const folderName = "Qararah WhatsApp Catalogs";
const limit = 20 * 1024 * 1024;
async function token() {
  const value = await googleOauthAccessToken();
  if (!value) throw new Error("حساب Google Drive غير مربوط بالمنظومة.");
  return value;
}
async function folder(access: string, create: boolean) {
  const q = `name = '${folderName}' and mimeType = 'application/vnd.google-apps.folder' and 'root' in parents and trashed = false`;
  const response = await fetch(`${api}/files?${new URLSearchParams({q, fields: "files(id)", pageSize: "10"})}`, { headers: {authorization: `Bearer ${access}`}, cache: "no-store", signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error("تعذر قراءة مجلد كتالوجات البوت.");
  const data = await response.json() as {files: {id: string}[]};
  if (data.files.length > 1) throw new Error("يوجد أكثر من مجلد للكتالوجات؛ تواصل مع الإدارة.");
  if (data.files[0]) return data.files[0].id;
  if (!create) return null;
  const made = await fetch(`${api}/files?fields=id`, { method: "POST", headers: {authorization: `Bearer ${access}`, "content-type": "application/json"}, body: JSON.stringify({name: folderName, mimeType: "application/vnd.google-apps.folder", parents: ["root"]}), signal: AbortSignal.timeout(15000) });
  const madeData = await made.json() as {id?: string};
  if (!made.ok || !madeData.id) throw new Error("تعذر إنشاء مجلد كتالوجات البوت.");
  return madeData.id;
}
export async function uploadBotCatalog(name: string, bytes: Uint8Array) {
  const info = identifyCatalogFile(name);
  if (!info || bytes.byteLength > limit || bytes.byteLength < 100 || Buffer.from(bytes.slice(0, 5)).toString() !== "%PDF-") throw new Error("اسم ملف الكتالوج أو محتواه غير صالح.");
  const access = await token(), parent = await folder(access, true);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const boundary = `catalog_${randomUUID().replaceAll("-", "")}`;
  const metadata = {name, mimeType: "application/pdf", parents: [parent], appProperties: {qararah_catalog: "1", branch: info.branch.id, color: info.color, date: info.date, sha256}};
  const body = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: application/pdf\r\n\r\n`), Buffer.from(bytes), Buffer.from(`\r\n--${boundary}--`)]);
  const response = await fetch(`https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,size,md5Checksum`, {method: "POST", headers: {authorization: `Bearer ${access}`, "content-type": `multipart/related; boundary=${boundary}`}, body, signal: AbortSignal.timeout(120000)});
  const data = await response.json() as {id?: string; size?: string; md5Checksum?: string};
  if (!response.ok || !data.id || Number(data.size) !== bytes.byteLength || data.md5Checksum !== createHash("md5").update(bytes).digest("hex")) throw new Error("تعذر رفع الكتالوج أو التحقق من سلامته.");
  return { id: data.id, name, branch: info.branch.id, color: info.color };
}
export async function readBotCatalog(branch: CatalogBranchId, color: CatalogColor) {
  const access = await token(), parent = await folder(access, false);
  if (!parent) throw new Error("كتالوجات البوت غير مرفوعة بعد.");
  const q = `'${parent}' in parents and trashed = false and appProperties has { key='qararah_catalog' and value='1' } and appProperties has { key='branch' and value='${branch}' } and appProperties has { key='color' and value='${color}' }`;
  const list = await fetch(`${api}/files?${new URLSearchParams({q, fields: "files(id,name,size,createdTime,appProperties)", orderBy: "createdTime desc", pageSize: "10"})}`, {headers: {authorization: `Bearer ${access}`}, cache: "no-store", signal: AbortSignal.timeout(15000)});
  if (!list.ok) throw new Error("تعذر العثور على الكتالوج في Drive.");
  const data = await list.json() as { files: {id: string; name: string; size: string; appProperties: {sha256: string}}[] };
  const file = data.files[0];
  if (!file || Number(file.size) > limit) throw new Error("نسخة الكتالوج المطلوبة غير متاحة.");
  const response = await fetch(`${api}/files/${encodeURIComponent(file.id)}?alt=media`, {headers: {authorization: `Bearer ${access}`}, cache: "no-store", signal: AbortSignal.timeout(60000)});
  if (!response.ok) throw new Error("تعذر تنزيل الكتالوج من Drive.");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length !== Number(file.size) || createHash("sha256").update(bytes).digest("hex") !== file.appProperties.sha256) throw new Error("لم تتطابق بصمة الكتالوج.");
  return {bytes, fileName: file.name, mimeType: "application/pdf"};
}

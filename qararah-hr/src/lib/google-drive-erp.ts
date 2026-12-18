import "server-only";
import { createHash, createSign, randomUUID } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import type { ErpReportSnapshot } from "./erp-report-sync";
import { isSyncDataset, type SyncDataset } from "./qararah-sync-datasets";
import { googleOauthAccessToken, googleOauthStatus } from "./google-drive-oauth";

const driveApi = "https://www.googleapis.com/drive/v3";
const uploadApi = "https://www.googleapis.com/upload/drive/v3";
const folderName = "Qararah 365 ERP";
const maxJsonBytes = 30 * 1024 * 1024;
const maxCompressedBytes = 20 * 1024 * 1024;
type DriveFile = { id: string; name: string; size?: string; createdTime?: string; md5Checksum?: string;
  parents?: string[]; appProperties?: Record<string, string> };
export type ErpSyncFile = { id: string; name: string; branch: string; dataset: SyncDataset; month: string;
  size: number; rowCount: number; createdTime: string; verified: boolean };

function serviceAccountConfigured() {
  return Boolean(process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL && process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY &&
    (process.env.GOOGLE_DRIVE_ERP_FOLDER_ID || process.env.GOOGLE_DRIVE_SALES_FOLDER_ID));
}

export async function driveSyncStatus() {
  const oauth = await googleOauthStatus();
  if (oauth.connected) return { configured: true, mode: "oauth" as const, email: oauth.email, oauthAvailable: true };
  if (serviceAccountConfigured()) return { configured: true, mode: "service_account" as const, email: null, oauthAvailable: oauth.available };
  return { configured: false, mode: null, email: null, oauthAvailable: oauth.available };
}

function rootFolderId() {
  const id = process.env.GOOGLE_DRIVE_ERP_FOLDER_ID || process.env.GOOGLE_DRIVE_SALES_FOLDER_ID;
  if (!serviceAccountConfigured() || !id || !/^[A-Za-z0-9_-]{10,}$/.test(id))
    throw new Error("إعداد Google Drive غير مكتمل. أضف حساب الخدمة ومعرّف المجلد على الخادم.");
  return id;
}

let cachedToken: { value: string; expiresAt: number } | null = null;
let checkedSharedRoot: { id: string; checkedAt: number } | null = null;
async function serviceAccountAccessToken() {
  rootFolderId();
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60000) return cachedToken.value;
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL!;
  const privateKey = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY!.replace(/\\n/g, "\n");
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: string) => Buffer.from(value).toString("base64url");
  const header = encode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = encode(JSON.stringify({ iss: email, scope: "https://www.googleapis.com/auth/drive",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  const unsigned = `${header}.${claim}`;
  const signer = createSign("RSA-SHA256");
  signer.update(unsigned);
  const assertion = `${unsigned}.${signer.sign(privateKey).toString("base64url")}`;
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
    cache: "no-store", signal: AbortSignal.timeout(15000),
  });
  const body = await response.json() as { access_token?: string; expires_in?: number };
  if (!response.ok || !body.access_token) throw new Error("تعذر تسجيل الدخول إلى Google Drive بحساب الخدمة.");
  cachedToken = { value: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 };
  return body.access_token;
}

type DriveContext = { token: string; root: string; mode: "oauth" | "service_account" };
async function driveContext(): Promise<DriveContext> {
  const oauthToken = await googleOauthAccessToken();
  if (oauthToken) return { token: oauthToken, root: "root", mode: "oauth" };
  return { token: await serviceAccountAccessToken(), root: rootFolderId(), mode: "service_account" };
}

async function findSyncFolder(context: DriveContext) {
  const { root, token } = context;
  if (context.mode === "service_account" && (!checkedSharedRoot || checkedSharedRoot.id !== root || Date.now() - checkedSharedRoot.checkedAt > 300000)) {
    const rootResponse = await fetch(`${driveApi}/files/${encodeURIComponent(root)}?${new URLSearchParams({ fields: "id,driveId,mimeType", supportsAllDrives: "true" })}`, {
      headers: { authorization: `Bearer ${token}` }, cache: "no-store", signal: AbortSignal.timeout(15000),
    });
    if (!rootResponse.ok) throw new Error("تعذر قراءة مجلد النسخ في Drive. تحقق من معرّفه وصلاحية حساب الخدمة.");
    const rootInfo = await rootResponse.json() as { id?: string; driveId?: string; mimeType?: string };
    if (rootInfo.id !== root || rootInfo.mimeType !== "application/vnd.google-apps.folder" || !rootInfo.driveId)
      throw new Error("مجلد النسخ يجب أن يكون داخل Shared Drive. حساب Gmail الشخصي يحتاج ربط OAuth.");
    checkedSharedRoot = { id: root, checkedAt: Date.now() };
  }
  const q = `'${root}' in parents and name = '${folderName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const params = new URLSearchParams({ q, fields: "files(id,name)", pageSize: "10", supportsAllDrives: "true",
    includeItemsFromAllDrives: "true" });
  const response = await fetch(`${driveApi}/files?${params}`, {
    headers: { authorization: `Bearer ${token}` }, cache: "no-store", signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error("تعذر قراءة مجلد Google Drive أو صلاحياته.");
  const body = await response.json() as { files?: DriveFile[] };
  return body.files?.[0]?.id ?? null;
}

async function ensureSyncFolder(context: DriveContext) {
  const { token } = context;
  const existing = await findSyncFolder(context);
  if (existing) return existing;
  const response = await fetch(`${driveApi}/files?${new URLSearchParams({ fields: "id,name", supportsAllDrives: "true" })}`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ name: folderName, mimeType: "application/vnd.google-apps.folder", parents: [context.root] }),
    cache: "no-store", signal: AbortSignal.timeout(15000),
  });
  const body = await response.json() as { id?: string };
  if (!response.ok || !body.id) throw new Error("تعذر إنشاء مجلد نسخ ERP في Google Drive. تحقق من صلاحية التحرير.");
  return body.id;
}

function fileInfo(file: DriveFile): ErpSyncFile | null {
  const properties = file.appProperties ?? {};
  if (properties.qararah_erp_sync !== "1" || !file.id || !properties.branch ||
    !properties.month || !isSyncDataset(properties.dataset || "")) return null;
  return { id: file.id, name: file.name, branch: properties.branch, dataset: properties.dataset as SyncDataset,
    month: properties.month, size: Number(file.size) || 0, rowCount: Number(properties.row_count) || 0,
    createdTime: file.createdTime || "", verified: properties.verified === "1" };
}

export async function listErpSyncFiles(month?: string): Promise<ErpSyncFile[]> {
  const context = await driveContext();
  const { token } = context;
  const folder = await findSyncFolder(context);
  if (!folder) return [];
  const files: ErpSyncFile[] = [];
  let pageToken = "";
  do {
    const q = `'${folder}' in parents and trashed = false and appProperties has { key='qararah_erp_sync' and value='1' }`;
    const params = new URLSearchParams({ q, pageSize: "1000", orderBy: "createdTime desc",
      fields: "nextPageToken,files(id,name,size,createdTime,appProperties)", supportsAllDrives: "true",
      includeItemsFromAllDrives: "true" });
    if (pageToken) params.set("pageToken", pageToken);
    const response = await fetch(`${driveApi}/files?${params}`, {
      headers: { authorization: `Bearer ${token}` }, cache: "no-store", signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error("تعذر قراءة قائمة نسخ ERP من Google Drive.");
    const body = await response.json() as { files?: DriveFile[]; nextPageToken?: string };
    for (const file of body.files ?? []) {
      const info = fileInfo(file);
      if (info && (!month || info.month === month)) files.push(info);
    }
    pageToken = body.nextPageToken || "";
  } while (pageToken);
  return files;
}

async function inspectErpSyncFile(fileId: string, markVerified: boolean) {
  if (!/^[A-Za-z0-9_-]{10,}$/.test(fileId)) throw new Error("معرّف ملف النسخة غير صالح.");
  const context = await driveContext();
  const { token } = context;
  const folder = await findSyncFolder(context);
  if (!folder) throw new Error("مجلد نسخ ERP غير موجود.");
  const params = new URLSearchParams({ fields: "id,name,size,md5Checksum,parents,appProperties", supportsAllDrives: "true" });
  const metadataResponse = await fetch(`${driveApi}/files/${encodeURIComponent(fileId)}?${params}`, {
    headers: { authorization: `Bearer ${token}` }, cache: "no-store", signal: AbortSignal.timeout(15000),
  });
  if (!metadataResponse.ok) throw new Error("تعذر قراءة معلومات ملف النسخة.");
  const metadata = await metadataResponse.json() as DriveFile;
  if (metadata.id !== fileId || !metadata.parents?.includes(folder) || !fileInfo(metadata))
    throw new Error("ملف النسخة لا يتبع مجلد مزامنة ERP.");
  const response = await fetch(`${driveApi}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, {
    headers: { authorization: `Bearer ${token}` }, cache: "no-store", signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error("تعذر تنزيل النسخة للتحقق منها.");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > maxCompressedBytes || createHash("sha256").update(bytes).digest("hex") !== metadata.appProperties?.sha256)
    throw new Error("بصمة النسخة غير مطابقة؛ لا تعتمد هذا الملف.");
  let snapshot: ErpReportSnapshot;
  try { snapshot = JSON.parse(gunzipSync(bytes, { maxOutputLength: maxJsonBytes }).toString("utf8")) as ErpReportSnapshot; }
  catch { throw new Error("تعذر فك ضغط النسخة أو قراءة بياناتها."); }
  if (snapshot.format !== "qararah365-report-snapshot" || snapshot.schema !== 1 ||
    snapshot.branch !== metadata.appProperties?.branch || snapshot.month !== metadata.appProperties?.month ||
    snapshot.dataset !== metadata.appProperties?.dataset || snapshot.rowCount !== Number(metadata.appProperties?.row_count) ||
    !/^20\d{2}-\d{2}-\d{2}$/.test(snapshot.from) || !/^20\d{2}-\d{2}-\d{2}$/.test(snapshot.to) ||
    !snapshot.company || !snapshot.fetchedAt || !Number.isInteger(snapshot.rowCount) || snapshot.rowCount < 0)
    throw new Error("محتوى النسخة لا يطابق وصفها؛ لا تعتمد هذا الملف.");
  if (markVerified && metadata.appProperties?.verified !== "1") {
    const update = await fetch(`${driveApi}/files/${encodeURIComponent(fileId)}?${new URLSearchParams({ fields: "id", supportsAllDrives: "true" })}`, {
      method: "PATCH", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ appProperties: { ...metadata.appProperties, verified: "1" } }),
      cache: "no-store", signal: AbortSignal.timeout(15000),
    });
    if (!update.ok) throw new Error("النسخة سليمة لكن تعذر تثبيت حالة التحقق في Google Drive.");
  }
  return { snapshot, size: bytes.length };
}

export async function readErpSyncSnapshot(fileId: string): Promise<ErpReportSnapshot> {
  return (await inspectErpSyncFile(fileId, false)).snapshot;
}

export async function verifyErpSyncFile(fileId: string) {
  const { snapshot, size } = await inspectErpSyncFile(fileId, true);
  return { fileId, branch: snapshot.branch, dataset: snapshot.dataset, month: snapshot.month,
    rowCount: snapshot.rowCount, size, fetchedAt: snapshot.fetchedAt };
}

export async function uploadErpSyncSnapshot(snapshot: ErpReportSnapshot) {
  const raw = Buffer.from(JSON.stringify(snapshot), "utf8");
  if (raw.length > maxJsonBytes) throw new Error("حجم التقرير كبير؛ لم تُحفظ نسخة ناقصة. اختر فترة أصغر عند إضافة تقسيم الفترات.");
  const compressed = gzipSync(raw, { level: 6 });
  if (compressed.length > maxCompressedBytes) throw new Error("حجم الملف المضغوط يتجاوز حد المزامنة؛ لم تُحفظ نسخة ناقصة.");
  const sha256 = createHash("sha256").update(compressed).digest("hex");
  const md5 = createHash("md5").update(compressed).digest("hex");
  const context = await driveContext();
  const { token } = context;
  const folder = await ensureSyncFolder(context);
  const boundary = `qararah_erp_${randomUUID().replace(/-/g, "")}`;
  const metadata = {
    name: `${snapshot.branch}__${snapshot.month}__${snapshot.dataset}__${snapshot.fetchedAt.replace(/[:.]/g, "-")}.json.gz`,
    mimeType: "application/gzip", parents: [folder],
    appProperties: { qararah_erp_sync: "1", branch: snapshot.branch, month: snapshot.month,
      dataset: snapshot.dataset, row_count: String(snapshot.rowCount), sha256, verified: "0" },
  };
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: application/gzip\r\n\r\n`),
    compressed, Buffer.from(`\r\n--${boundary}--`),
  ]);
  const response = await fetch(`${uploadApi}/files?${new URLSearchParams({ uploadType: "multipart",
    fields: "id,name,size,createdTime,md5Checksum,appProperties", supportsAllDrives: "true" })}`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": `multipart/related; boundary=${boundary}` },
    body, cache: "no-store", signal: AbortSignal.timeout(60000),
  });
  const created = await response.json() as DriveFile;
  if (!response.ok || !created.id) throw new Error("تعذر حفظ نسخة التقرير في Google Drive.");
  if (created.md5Checksum !== md5 || Number(created.size) !== compressed.length)
    throw new Error("تم رفع الملف لكن فشل تحقق الحجم أو البصمة؛ لا تعتمد النسخة.");
  await verifyErpSyncFile(created.id);
  return { id: created.id, name: created.name || metadata.name, branch: snapshot.branch, dataset: snapshot.dataset,
    month: snapshot.month, size: compressed.length, rawSize: raw.length, rowCount: snapshot.rowCount,
    createdTime: created.createdTime || snapshot.fetchedAt, verified: true };
}

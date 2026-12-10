import "server-only";

const driveScope = "https://www.googleapis.com/auth/drive";
const driveApi = "https://www.googleapis.com/drive/v3";
const uploadApi = "https://www.googleapis.com/upload/drive/v3";

type ServiceAccount = { client_email: string; private_key: string };
export type SalesDriveKind = "invoices" | "customers" | "ledger" | "size_entries";
export type SalesDriveFile = {
  id: string;
  name: string;
  kind: SalesDriveKind;
  month: string;
  size: number | null;
  createdTime: string | null;
  modifiedTime: string | null;
};

function getServiceAccount(): ServiceAccount {
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const privateKey = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.replace(/\\n/g, "\n");
  if (!email || !privateKey || !process.env.GOOGLE_DRIVE_SALES_FOLDER_ID) {
    throw new Error("Google Drive sales integration is not configured.");
  }
  return { client_email: email, private_key: privateKey };
}

function base64Url(value: string | Buffer) {
  return Buffer.from(value).toString("base64url");
}

let cachedToken: { value: string; expiresAt: number } | null = null;

async function accessToken() {
  const account = getServiceAccount();
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value;
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64Url(JSON.stringify({
    iss: account.client_email,
    scope: driveScope,
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  }));
  const unsigned = `${header}.${claim}`;
  const signature = await import("node:crypto").then(({ createSign }) => {
    const signer = createSign("RSA-SHA256");
    signer.update(unsigned);
    return signer.sign(account.private_key).toString("base64url");
  });
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${signature}` }),
    cache: "no-store",
  });
  const payload = await response.json() as { access_token?: string; expires_in?: number; error_description?: string };
  if (!response.ok || !payload.access_token) throw new Error(payload.error_description || "Google Drive authentication failed.");
  cachedToken = { value: payload.access_token, expiresAt: Date.now() + (payload.expires_in ?? 3600) * 1000 };
  return payload.access_token;
}

function validateMonth(month: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error("Invalid sales period.");
}

export async function listSalesDriveFiles(month: string): Promise<SalesDriveFile[]> {
  validateMonth(month);
  const token = await accessToken();
  const folderId = process.env.GOOGLE_DRIVE_SALES_FOLDER_ID!;
  const query = `'${folderId.replace(/'/g, "\\'")}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`;
  const params = new URLSearchParams({
    q: query,
    pageSize: "1000",
    orderBy: "modifiedTime desc",
    fields: "files(id,name,size,createdTime,modifiedTime,appProperties),nextPageToken",
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true",
  });
  const response = await fetch(`${driveApi}/files?${params}`, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
  const data = await response.json() as { files?: Array<{ id: string; name: string; size?: string; createdTime?: string; modifiedTime?: string; appProperties?: Record<string, string> }>; error?: { message?: string } };
  if (!response.ok) throw new Error(data.error?.message || "Could not list Google Drive sales files.");
  return (data.files ?? []).flatMap((file) => {
    const kind = file.appProperties?.qararah_sales_kind;
    const fileMonth = file.appProperties?.qararah_sales_month;
    if (fileMonth !== month || !["invoices", "customers", "ledger", "size_entries"].includes(kind ?? "")) return [];
    return [{ id: file.id, name: file.name, kind: kind as SalesDriveKind, month, size: file.size ? Number(file.size) : null, createdTime: file.createdTime ?? null, modifiedTime: file.modifiedTime ?? null }];
  });
}

export async function uploadSalesDriveFile(file: File, month: string, kind: SalesDriveKind) {
  validateMonth(month);
  if (!file.name.toLowerCase().endsWith(".xlsx") || file.size > 25 * 1024 * 1024) throw new Error("Sales files must be .xlsx and no larger than 25 MB.");
  if (!["invoices", "customers", "ledger", "size_entries"].includes(kind)) throw new Error("Unsupported sales file type.");
  const token = await accessToken();
  const boundary = `qararah_sales_${crypto.randomUUID().replace(/-/g, "")}`;
  const metadata = {
    name: file.name,
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    parents: [process.env.GOOGLE_DRIVE_SALES_FOLDER_ID!],
    appProperties: { qararah_sales_month: month, qararah_sales_kind: kind },
  };
  const fileBytes = Buffer.from(await file.arrayBuffer());
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n`),
    fileBytes,
    Buffer.from(`\r\n--${boundary}--`),
  ]);
  const response = await fetch(`${uploadApi}/files?uploadType=multipart&fields=id,name,size,createdTime,modifiedTime,appProperties`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": `multipart/related; boundary=${boundary}` },
    body,
    cache: "no-store",
  });
  const created = await response.json() as { id?: string; name?: string; size?: string; createdTime?: string; modifiedTime?: string; error?: { message?: string } };
  if (!response.ok || !created.id) throw new Error(created.error?.message || "Could not upload sales file to Google Drive.");
  return { id: created.id, name: created.name ?? file.name, kind, month, size: created.size ? Number(created.size) : file.size, createdTime: created.createdTime ?? null, modifiedTime: created.modifiedTime ?? null } satisfies SalesDriveFile;
}

export async function downloadSalesDriveFile(fileId: string) {
  if (!/^[A-Za-z0-9_-]{10,}$/.test(fileId)) throw new Error("Invalid Google Drive file ID.");
  const token = await accessToken();
  const folderId = process.env.GOOGLE_DRIVE_SALES_FOLDER_ID!;
  const metadataParams = new URLSearchParams({ fields: "id,name,mimeType,parents,appProperties", supportsAllDrives: "true" });
  const metadataResponse = await fetch(`${driveApi}/files/${encodeURIComponent(fileId)}?${metadataParams}`, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
  const metadata = await metadataResponse.json() as { id?: string; name?: string; mimeType?: string; parents?: string[]; appProperties?: Record<string, string>; error?: { message?: string } };
  if (!metadataResponse.ok || metadata.id !== fileId || !metadata.parents?.includes(folderId) || !metadata.appProperties?.qararah_sales_kind) {
    throw new Error(metadata.error?.message || "Sales file was not found in the configured Drive folder.");
  }
  const response = await fetch(`${driveApi}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
  if (!response.ok) throw new Error("Could not download the Drive sales file.");
  return { name: metadata.name || "sales.xlsx", body: Buffer.from(await response.arrayBuffer()) };
}

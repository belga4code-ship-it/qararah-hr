import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import { usesSimplifiedReports } from "@/lib/whatsapp-report-policy";

const maxBytes = 1024 * 1024;
const maxSeconds = 30;
const commands = ["فحص الفروع", "فحص شامل", "آخر حركة", "الأسبوع", "الوضع المالي", "مجمل الربح", "شن يحتاج متابعة", "من أول السنة", "آخر ستة شهور", "الشهر اللي فات", "الأسبوع اللي فات", "تحصيل اليوم", "اليوم", "أمس", "الشهر", "المبيعات", "التحصيل", "الديون", "الأرباح", "الفروع", "المندوبين", "صورة", "القائمة"] as const;
const aliases = new Map<string, typeof commands[number]>([
  ["شن بعنا اليوم", "اليوم"],
  ["قداش بعنا اليوم", "اليوم"],
  ["وريني مبيعات اليوم", "اليوم"],
  ["مبيعات اليوم", "اليوم"],
  ["قداش حصلنا اليوم", "تحصيل اليوم"],
  ["مبيعات الاسبوع", "الأسبوع"],
  ["شن بعنا الاسبوع هذا", "الأسبوع"],
  ["مبيعات الشهر", "الشهر"],
  ["اداء الشركه", "الشهر"],
  ["مقارنه الفروع", "الفروع"],
  ["اخر 6 شهور", "آخر ستة شهور"],
  ["مبيعات امس", "أمس"],
  ["السلام عليكم", "القائمة"],
]);
const clarify = "اختر أمرًا واحدًا فقط، صوتًا أو كتابةً: " + commands.join("، ");
const unavailable = "الأوامر الصوتية غير مفعّلة حاليًا. اكتب «القائمة» لعرض الخيارات.";
const failed = "تعذر فهم التسجيل. أرسل ملاحظة صوتية قصيرة حتى ٣٠ ثانية أو اكتب «القائمة».";

export async function canUseSimplifiedChannel(
  db: ReturnType<typeof createAdminClient>, phone: string, channel: "voice" | "visual" | "health",
) {
  const { data, error } = await db.from("whatsapp_report_users")
    .select("enabled,branch_id,owner_mode,simplified_reports").eq("phone", phone).maybeSingle();
  if(channel==="health") return !error && data?.enabled===true;
  return !error && !!data && usesSimplifiedReports(data) && (channel === "visual" || data.owner_mode === true);
}

function normalized(text: string) {
  return text.normalize("NFKC").replace(/[\u064B-\u065F\u0670ـ]/g, "").replace(/[أإآ]/g, "ا")
    .replace(/ة/g,"ه").trim().replace(/[.،!؟?]+$/, "").trim();
}

export function ownerVoiceCommand(text: string) {
  const value = normalized(text);
  return commands.find(command => normalized(command) === value) ?? aliases.get(value);
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid voice note");
}

function checkMetadata(mime: string | null | undefined, size: number, seconds?: number | null) {
  check(/^audio\/ogg(?:\s*;\s*codecs=opus)?$/i.test(mime || ""));
  check(Number.isSafeInteger(size) && size > 0 && size <= maxBytes);
  if (seconds != null) check(seconds > 0 && seconds <= maxSeconds);
}

async function collect(stream: AsyncIterable<Uint8Array>, size: number) {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    check(total <= size);
    chunks.push(chunk);
  }
  check(total === size);
  return Buffer.concat(chunks);
}

// Cloud omits duration. Count Opus frames even if the sender understates the Ogg timestamp.
function checkDuration(data: Buffer) {
  let offset = 0, packet = 0, start = -1, milliseconds = 0;
  const serial = data.readUInt32LE(14);
  while (offset < data.length) {
    check(data.toString("ascii", offset, offset + 4) === "OggS" && data.readUInt32LE(offset + 14) === serial);
    const granule = data.readBigInt64LE(offset + 6);
    check(granule >= BigInt(-1) && granule <= BigInt(maxSeconds * 48000 + 3840));
    const count = data.readUInt8(offset + 26);
    const table = offset + 27;
    offset = table + count;
    check(offset <= data.length);
    for (let i = 0; i < count; i++) {
      const length = data[table + i];
      if (start < 0) start = offset;
      offset += length;
      check(offset <= data.length);
      if (length === 255) continue;
      check(offset > start);
      if (packet < 2) {
        check(offset - start >= 8 && data.toString("ascii", start, start + 8) === (packet ? "OpusTags" : "OpusHead"));
      } else {
        const toc = data[start], config = toc >> 3, code = toc & 3;
        const frame = config < 12 ? [10, 20, 40, 60][config % 4] : config < 16 ? [10, 20][config % 2] : 2.5 * (2 ** (config % 4));
        if (code === 3) check(offset - start >= 2);
        const frames = code === 0 ? 1 : code === 3 ? data[start + 1] & 63 : 2;
        check(frames > 0 && frame * frames <= 120);
        milliseconds += frame * frames;
        check(milliseconds <= maxSeconds * 1000);
      }
      packet++;
      start = -1;
    }
  }
  check(start === -1 && milliseconds > 0);
}

export type CloudAudio = { id?: string; mime_type?: string; voice?: boolean; seconds?: number };

export async function cloudVoice(audio: CloudAudio) {
  const token = process.env.WHATSAPP_CLOUD_TOKEN;
  check(token && audio.voice === true && typeof audio.id === "string" && /^\d{1,32}$/.test(audio.id));
  const options: RequestInit = { headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
    redirect: "error", signal: AbortSignal.timeout(15000) };
  const metadata = await fetch(`https://graph.facebook.com/v23.0/${audio.id}`, options);
  check(metadata.ok);
  const media = await metadata.json();
  checkMetadata(media.mime_type, media.file_size, audio.seconds);
  if (audio.mime_type) checkMetadata(audio.mime_type, media.file_size);
  const url = new URL(media.url);
  check(url.origin === "https://lookaside.fbsbx.com" && !url.username && !url.password &&
    url.pathname.startsWith("/whatsapp_business/"));
  const response = await fetch(url, options);
  check(response.ok && response.body);
  const length = response.headers.get("content-length");
  check(!length || Number(length) === media.file_size);
  const reader = response.body.getReader();
  async function* chunks() {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) return;
        yield value;
      }
    } finally {
      await reader.cancel();
    }
  }
  return collect(chunks(), media.file_size);
}

export async function qrVoice(audio: { ptt?: boolean | null; mimetype?: string | null; seconds?: number | null; fileLength?: unknown },
  download: () => Promise<AsyncIterable<Uint8Array>>) {
  check(audio.ptt === true);
  const size = Number(audio.fileLength);
  checkMetadata(audio.mimetype, size, audio.seconds);
  return collect(await download(), size);
}

export async function readOwnerVoice(load: () => Promise<Buffer>) {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (process.env.WHATSAPP_OWNER_VOICE_ENABLED !== "true" || !key) return { reply: unavailable };
  try {
    const data = await load();
    check(data.length <= maxBytes);
    checkDuration(data);
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(data)], { type: "audio/ogg" }), "voice.ogg");
    form.set("model", "gpt-4o-mini-transcribe");
    form.set("language", "ar");
    const response = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST", headers: { Authorization: `Bearer ${key}` }, body: form,
      redirect: "error", cache: "no-store", signal: AbortSignal.timeout(20000),
    });
    check(response.ok);
    const command = ownerVoiceCommand((await response.json()).text);
    return command ? { command } : { reply: clarify };
  } catch {
    return { reply: failed };
  }
}

import { NextRequest, NextResponse } from "next/server";
import { verifyAuth } from "@/lib/api-auth";
import { getSupabaseAdmin } from "@/lib/supabase";

// ย่อรูปรายงานงานเก่าใน bucket document-attachments (Pom อนุมัติ 16 ธ.ค. 2569: "ย่อรูปเก่ากว่า 3 เดือน")
// - GET  : รายการรูปที่เข้าเกณฑ์ (ไฟล์ rpt-* ที่ root, เก่ากว่า 90 วัน, ใหญ่กว่า 250KB)
// - POST : รับรูปที่ย่อแล้วจากเบราว์เซอร์ แล้วเขียนทับไฟล์เดิม (ชื่อเดิม → ลิงก์ในรายงานยังใช้ได้)
// ⚠️ การเขียนทับย้อนกลับไม่ได้ — จำกัดเฉพาะ admin/ceo/coo และตรวจเกณฑ์ซ้ำฝั่ง server ทุกไฟล์
export const dynamic = "force-dynamic";

const BUCKET = "document-attachments";
const MIN_AGE_DAYS = 90;
const MIN_SIZE = 250 * 1024;
const SUPER = ["admin", "ceo", "coo"];

type Obj = { name: string; created_at: string | null; metadata: { size?: number; mimetype?: string } | null };

function eligible(o: Obj): boolean {
  if (!o.name.startsWith("rpt-")) return false;
  const size = o.metadata?.size ?? 0;
  const mime = o.metadata?.mimetype ?? "";
  if (size <= MIN_SIZE || !/^image\/(jpeg|png|webp)$/.test(mime)) return false;
  if (!o.created_at) return false;
  return Date.now() - new Date(o.created_at).getTime() > MIN_AGE_DAYS * 86400_000;
}

async function listRoot(): Promise<Obj[]> {
  const db = getSupabaseAdmin();
  const out: Obj[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await db.storage.from(BUCKET).list("", { limit: 1000, offset, sortBy: { column: "name", order: "asc" } });
    if (error) throw error;
    out.push(...((data ?? []) as Obj[]));
    if (!data || data.length < 1000) break;
  }
  return out;
}

export async function GET(req: NextRequest) {
  const { error } = await verifyAuth(req, SUPER);
  if (error) return NextResponse.json({ error }, { status: 403 });
  try {
    const files = (await listRoot()).filter(eligible).map(o => ({ name: o.name, size: o.metadata?.size ?? 0 }));
    return NextResponse.json({ files, totalBytes: files.reduce((s, f) => s + f.size, 0) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "list failed" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const { error } = await verifyAuth(req, SUPER);
  if (error) return NextResponse.json({ error }, { status: 403 });
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return NextResponse.json({ error: "missing service key" }, { status: 500 });

  const form = await req.formData();
  const name = String(form.get("name") ?? "");
  const file = form.get("file");
  if (!name || name.includes("/") || !(file instanceof Blob)) return NextResponse.json({ error: "bad request" }, { status: 400 });
  if (file.type !== "image/jpeg") return NextResponse.json({ error: "ต้องเป็น JPEG ที่ย่อแล้ว" }, { status: 400 });

  // ตรวจเกณฑ์ซ้ำจากข้อมูลจริงใน storage — กันการเขียนทับไฟล์ที่ไม่เข้าเกณฑ์
  const db = getSupabaseAdmin();
  const { data: found, error: lErr } = await db.storage.from(BUCKET).list("", { limit: 1, search: name });
  const orig = (found as Obj[] | null)?.find(o => o.name === name);
  if (lErr || !orig) return NextResponse.json({ error: "ไม่พบไฟล์เดิม" }, { status: 404 });
  if (!eligible(orig)) return NextResponse.json({ error: "ไฟล์ไม่เข้าเกณฑ์" }, { status: 400 });
  if (file.size >= (orig.metadata?.size ?? 0) * 0.9) return NextResponse.json({ skipped: true, reason: "ย่อแล้วเล็กลงไม่ถึง 10%" });

  const { error: upErr } = await db.storage.from(BUCKET).upload(name, file, { upsert: true, contentType: "image/jpeg" });
  if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 });
  return NextResponse.json({ ok: true, before: orig.metadata?.size ?? 0, after: file.size });
}

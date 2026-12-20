import { NextRequest, NextResponse } from "next/server";
import { verifyAuth } from "@/lib/api-auth";
import { getSupabaseAdmin } from "@/lib/supabase";

// เรียกคืนรูปรายงานของแปลงจากไฟล์สำรองใน OneDrive (Pom สั่ง 19 ธ.ค. 2569 "ย้ายไป OneDrive แล้วมีปุ่มเรียกคืน")
// หน้าจออัปไฟล์กลับเข้า storage เองก่อน (path เดิมจาก รายการรูป.csv) แล้วเรียก API นี้เพื่อผูกรูปกลับเข้ารายงานเดิม
// ความปลอดภัย: เฉพาะ admin/ceo/coo · path ต้องเป็น rpt-<uuid รายงาน>-*.jpg ที่ root ของ document-attachments
// · ต้องมีไฟล์อยู่จริงใน storage · รายงานต้องยังอยู่ · ไม่สร้างแถวซ้ำถ้ามีแถวที่ชี้ไฟล์นี้อยู่แล้ว · ไม่ลบหรือเขียนทับอะไร
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BUCKET = "document-attachments";
const SUPER = ["admin", "ceo", "coo"];
const PATH_RE = /^rpt-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-(\d{10,14})-\d+\.(jpe?g|png|webp)$/i;

type In = { path: string; caption: string };

export async function POST(req: NextRequest) {
  const { error } = await verifyAuth(req, SUPER);
  if (error) return NextResponse.json({ error }, { status: 403 });
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return NextResponse.json({ error: "missing service key" }, { status: 500 });

  const body = (await req.json().catch(() => ({}))) as { items?: In[] };
  const items = (body.items ?? []).slice(0, 50);
  const db = getSupabaseAdmin();
  // ตัด / ท้าย URL ออก กันลิงก์เป็น //storage (เจอตอนทดสอบเรียกคืน A04 20 ธ.ค.)
  const base = `${(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "")}/storage/v1/object/public/${BUCKET}/`;
  const results: { path: string; status: "linked" | "exists" | "skipped"; reason?: string }[] = [];

  for (const it of items) {
    const path = String(it.path ?? "");
    const m = path.match(PATH_RE);
    if (!m) { results.push({ path, status: "skipped", reason: "ชื่อไฟล์ไม่ใช่รูปรายงาน" }); continue; }
    const reportId = m[1];
    const fileUrl = base + path;

    const { data: dup } = await db.from("work_report_attachments").select("id").like("file_url", `%/${path}`).limit(1);
    if (dup && dup.length) { results.push({ path, status: "exists" }); continue; }

    const { data: obj } = await db.storage.from(BUCKET).list("", { search: path, limit: 1 });
    if (!obj || !obj.some(o => o.name === path)) { results.push({ path, status: "skipped", reason: "ยังไม่มีไฟล์ใน storage" }); continue; }

    const { data: rep } = await db.from("work_reports").select("id").eq("id", reportId).maybeSingle();
    if (!rep) { results.push({ path, status: "skipped", reason: "ไม่พบรายงานเดิม (ไฟล์อยู่ใน storage แล้ว แต่ไม่ได้ผูก)" }); continue; }

    const ms = Number(m[2]);
    const { error: iErr } = await db.from("work_report_attachments").insert({
      report_id: reportId,
      file_url: fileUrl,
      file_name: path,
      caption: (it.caption ?? "").trim() || null,
      uploaded_at: Number.isFinite(ms) ? new Date(ms).toISOString() : undefined,
    });
    results.push(iErr ? { path, status: "skipped", reason: iErr.message } : { path, status: "linked" });
  }
  return NextResponse.json({ results });
}

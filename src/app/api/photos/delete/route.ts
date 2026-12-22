import { NextRequest, NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { verifyAuth } from "@/lib/api-auth";
import { getSupabaseAdmin } from "@/lib/supabase";
import { isManagerRole } from "@/lib/roles";

// ลบรูปรายงาน / รายการงานก่อสร้าง พร้อมไฟล์จริงใน storage
// ฝั่งเบราว์เซอร์ไม่มีสิทธิ์ลบไฟล์ใน 2 bucket นี้ (และไม่เปิดให้) จึงต้องตรวจสิทธิ์แล้วลบที่ server
export const dynamic = "force-dynamic";

// ลบเฉพาะไฟล์ที่ชื่อขึ้นต้นตรงกับรายการที่ถูกลบ กันการชี้ URL ไปลบไฟล์ของคนอื่น
function ownPath(url: string | null, bucket: string, prefix: string): string | null {
  const m = (url ?? "").match(/\/storage\/v1\/object\/(?:public\/|sign\/)?([^/?]+)\/(.+?)(?:\?|$)/);
  if (!m || m[1] !== bucket) return null;
  const path = decodeURIComponent(m[2]);
  return path.startsWith(prefix) && !path.includes("..") ? path : null;
}

async function removeFiles(db: SupabaseClient, bucket: string, paths: string[]) {
  if (!paths.length) return 0;
  const { data, error } = await db.storage.from(bucket).remove(paths);
  if (error) console.error("[photos/delete]", bucket, error.message);
  return data?.length ?? 0;
}

export async function POST(req: NextRequest) {
  const { user, error: authError } = await verifyAuth(req);
  if (authError || !user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return NextResponse.json({ error: "ระบบลบไฟล์ยังไม่พร้อม" }, { status: 500 });

  const body = (await req.json().catch(() => ({}))) as { kind?: string; id?: string };
  const id = String(body.id ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  const admin = getSupabaseAdmin();

  if (body.kind === "report_attachment") {
    // ลบแถวด้วยสิทธิ์ของผู้ใช้เอง — RLS อนุญาตเฉพาะเจ้าของรายงานหรือผู้จัดการ
    const asUser = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
      auth: { persistSession: false },
      global: { headers: { Authorization: req.headers.get("Authorization")! } },
    });
    const { data, error } = await asUser.from("work_report_attachments").delete().eq("id", id).select("report_id,file_url");
    if (error) return NextResponse.json({ error: "ลบรูปไม่สำเร็จ" }, { status: 500 });
    const row = data?.[0] as { report_id: string; file_url: string | null } | undefined;
    if (!row) return NextResponse.json({ error: "ไม่มีสิทธิ์ลบรูปนี้ หรือรูปถูกลบไปแล้ว" }, { status: 403 });

    const path = ownPath(row.file_url, "document-attachments", `rpt-${row.report_id}-`);
    // ไฟล์เดียวกันอาจถูกอ้างจากหลายแถว — ยังมีแถวอื่นใช้อยู่ให้เก็บไฟล์ไว้
    const { count, error: cErr } = await admin.from("work_report_attachments")
      .select("id", { count: "exact", head: true }).eq("file_url", row.file_url ?? "");
    const files = path && !cErr && count === 0 ? await removeFiles(admin, "document-attachments", [path]) : 0;
    return NextResponse.json({ ok: true, files });
  }

  if (body.kind === "installment_task") {
    const meta = (user.app_metadata ?? {}) as { role?: string; department?: string };
    const allowed = isManagerRole(meta.role) || meta.role === "engineer" || meta.department === "ฝ่ายก่อสร้าง";
    if (!allowed) return NextResponse.json({ error: "ไม่มีสิทธิ์ลบรายการงาน" }, { status: 403 });
    const { data, error } = await admin.from("installment_tasks").delete().eq("id", id).select("photo_url,photo_urls");
    if (error) return NextResponse.json({ error: "ลบรายการงานไม่สำเร็จ" }, { status: 500 });
    const row = data?.[0] as { photo_url: string | null; photo_urls: string[] | null } | undefined;
    if (!row) return NextResponse.json({ error: "ไม่พบรายการงานนี้" }, { status: 404 });
    const paths = [...new Set([...(row.photo_urls ?? []), row.photo_url]
      .map(u => ownPath(u, "installment-photos", `tasks/${id}-`))
      .filter((p): p is string => !!p))];
    const files = await removeFiles(admin, "installment-photos", paths);
    return NextResponse.json({ ok: true, files });
  }

  return NextResponse.json({ error: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
}

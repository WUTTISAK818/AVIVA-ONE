import { NextRequest, NextResponse } from "next/server";
import { verifyAuth } from "@/lib/api-auth";
import { getSupabaseAdmin } from "@/lib/supabase";

// ลบรูปรายงานงานของ "แปลงที่โอนแล้ว" ออกจากแอป (ไฟล์จริงใน storage + แถวใน work_report_attachments)
// Pom อนุมัติ 19 ธ.ค. 2569: "ถ้าตรวจสอบแล้วว่ามีการสำรองรูปครบหมดแล้ว ก็ลบรูปภาพได้เลย"
// ⚠️ ลบแล้วกู้คืนไม่ได้ — ต้องสำรองครบก่อน (ดู docs/WORK-TRACKER.md ชุดงาน #121)
// ความปลอดภัย (บังคับฝั่ง server ทุกครั้ง ไม่เชื่อหน้าจอ):
//  1) เฉพาะ admin/ceo/coo  2) เฉพาะแปลงใน ALLOWED_PLOTS (เพิ่มได้เมื่อ ONE ตรวจสำรองครบแล้วเท่านั้น)
//  3) แปลงต้องมีลีด Closed Deal ที่มี transfer_date  4) ต้องส่ง expectedCount ตรงกับที่นับได้จริง
//  5) ลบเฉพาะ bucket document-attachments ไฟล์ rpt-* ที่ root  6) ลบแถวอ้างอิงเฉพาะรูปที่ลบไฟล์สำเร็จ
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BUCKET = "document-attachments";
const SUPER = ["admin", "ceo", "coo"];
// แปลงที่ตรวจแล้วว่าสำรองครบ 100% ใน OneDrive (สรุปการสำรอง.csv 19 ธ.ค. 69: A07 627/627 · V30 65/65 · V31 111/111)
// V30/V31: Pom ยืนยันในแชต 19 ธ.ค. ว่า "โอนแล้ว" (วันโอนในระบบของสองแปลงนี้ยังต้องแก้ให้ตรงเอกสารจริง — ชุดงาน M12)
// 19 ธ.ค. 69 (ลีออนตรวจ): V15 386/386 · V16 70/70 · A01 20/20 · A04 11/11 · A06 20/20
//   นับไฟล์ใน OneDrive เอง ไม่มีไฟล์ 0 ไบต์ เปิดสุ่มได้ และทั้ง 5 แปลงมี Closed Deal + วันโอน
const ALLOWED_PLOTS = ["A07", "V30", "V31", "V15", "V16", "A01", "A04", "A06"];

type Att = { id: string; file_url: string | null; caption: string | null };

function plotOf(caption: string | null): string | null {
  const m = (caption ?? "").match(/^\s*([A-Za-zก-ฮ]{1,3})\s?-?\s?(\d{1,3})/);
  return m ? m[1].toUpperCase() + m[2].padStart(2, "0") : null;
}
function pathOf(url: string | null): string | null {
  const m = (url ?? "").match(/\/storage\/v1\/object\/(?:public\/|sign\/)?([^/?]+)\/(.+?)(?:\?|$)/);
  if (!m || m[1] !== BUCKET) return null;
  const p = decodeURIComponent(m[2]);
  return p.startsWith("rpt-") && !p.includes("/") ? p : null;
}

async function inspect(plot: string) {
  const db = getSupabaseAdmin();
  const num = parseInt(plot.replace(/\D/g, ""), 10);
  const { data: leads } = await db.from("leads").select("status,transfer_date").eq("plot_number", num).eq("status", "Closed Deal").not("transfer_date", "is", null);
  const transferred = (leads?.length ?? 0) > 0;
  const all: Att[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from("work_report_attachments").select("id,file_url,caption").order("uploaded_at").range(from, from + 999);
    if (error) throw error;
    all.push(...((data ?? []) as Att[]));
    if (!data || data.length < 1000) break;
  }
  const items = all.filter(a => plotOf(a.caption) === plot).map(a => ({ id: a.id, path: pathOf(a.file_url) }));
  return { transferred, items };
}

export async function GET(req: NextRequest) {
  const { error } = await verifyAuth(req, SUPER);
  if (error) return NextResponse.json({ error }, { status: 403 });
  try {
    const out = [];
    for (const plot of ALLOWED_PLOTS) {
      const { transferred, items } = await inspect(plot);
      out.push({ plot, transferred, photos: items.length, deletable: items.filter(i => i.path).length });
    }
    return NextResponse.json({ plots: out });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "inspect failed" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const { error } = await verifyAuth(req, SUPER);
  if (error) return NextResponse.json({ error }, { status: 403 });
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return NextResponse.json({ error: "missing service key" }, { status: 500 });

  const body = (await req.json().catch(() => ({}))) as { plot?: string; expectedCount?: number };
  const plot = String(body.plot ?? "");
  if (!ALLOWED_PLOTS.includes(plot)) return NextResponse.json({ error: "แปลงนี้ยังไม่อนุญาตให้ลบ" }, { status: 400 });

  try {
    const { transferred, items } = await inspect(plot);
    if (!transferred) return NextResponse.json({ error: "แปลงนี้ยังไม่มีข้อมูลโอน (Closed Deal + วันโอน)" }, { status: 400 });
    if (body.expectedCount !== items.length) return NextResponse.json({ error: `จำนวนไม่ตรง: หน้าจอ ${body.expectedCount} / ระบบ ${items.length}` }, { status: 409 });

    const db = getSupabaseAdmin();
    let removed = 0; let failed = 0;
    for (let i = 0; i < items.length; i += 50) {
      const chunk = items.slice(i, i + 50);
      const paths = chunk.map(c => c.path).filter((p): p is string => !!p);
      const { data, error: rErr } = paths.length ? await db.storage.from(BUCKET).remove(paths) : { data: [], error: null };
      if (rErr) { failed += chunk.length; continue; }
      const gone = new Set((data ?? []).map(d => d.name));
      const okIds = chunk.filter(c => c.path && gone.has(c.path)).map(c => c.id);
      failed += chunk.length - okIds.length;
      if (okIds.length) {
        const { error: dErr } = await db.from("work_report_attachments").delete().in("id", okIds);
        if (dErr) failed += okIds.length; else removed += okIds.length;
      }
    }
    return NextResponse.json({ ok: true, plot, removed, failed });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "remove failed" }, { status: 500 });
  }
}

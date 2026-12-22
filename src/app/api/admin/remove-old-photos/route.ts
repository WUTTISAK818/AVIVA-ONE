import { NextRequest, NextResponse } from "next/server";
import { verifyAuth } from "@/lib/api-auth";
import { getSupabaseAdmin } from "@/lib/supabase";

// ย้ายรูปรายงานที่เก่ากว่า 3 เดือนออกจากแอป (ไฟล์ใน storage + แถวอ้างอิง) — Pom สั่ง 19 ธ.ค. 2569
// ต้นฉบับอยู่ใน OneDrive "AVIVA ONE รูปรายแปลง" แล้ว (ตรวจรายไฟล์ 19 ธ.ค.) เรียกคืนได้ที่หน้า "เรียกคืนรูปแปลงจาก OneDrive"
// ความปลอดภัย: เฉพาะ admin/ceo/coo · เฉพาะกลุ่มใน ALLOWED_GROUPS · เฉพาะไฟล์ rpt-* ที่ root ที่สร้างก่อน 90 วัน
// · ต้องส่ง expectedCount ตรงกับที่นับได้จริง · ลบแถวเฉพาะรูปที่ลบไฟล์สำเร็จ
// · 20 ธ.ค. 69 (กฎ Pom "ต้องสำรองก่อนย้ายทุกครั้ง"): ต้องส่ง verified = รายชื่อไฟล์ที่หน้าเว็บเทียบกับ
//   รายการรูปทั้งหมด.csv ใน OneDrive แล้วว่ามีและขนาดตรง ถ้ามีไฟล์ใดไม่อยู่ในรายการ จะไม่ลบเลยสักไฟล์
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BUCKET = "document-attachments";
const SUPER = ["admin", "ceo", "coo"];
const NO_CODE = "ไม่มีรหัส";
const DAYS = 90;
// 19 ธ.ค. 69 ลีออนตรวจรายไฟล์ใน OneDrive: V28 974/974 (389.7 MB) · ไม่มีรหัส 310/310 (130.1 MB) ขนาดตรงทุกไฟล์
const ALLOWED_GROUPS = ["V28", NO_CODE];

type Att = { id: string; file_url: string | null; caption: string | null };
type Obj = { name: string; created_at: string | null; metadata?: { size?: number } | null };

function plotOf(caption: string | null): string | null {
  const m = (caption ?? "").match(/^\s*([A-Za-zก-ฮ]{1,3})\s?-?\s?(\d{1,3})/);
  return m ? m[1].toUpperCase() + m[2].padStart(2, "0") : null;
}
function pathOf(url: string | null): string | null {
  const m = (url ?? "").match(/\/storage\/v1\/object\/(?:public\/|sign\/)?([^/?]+)\/(.+?)(?:\?|$)/);
  if (!m || m[1] !== BUCKET) return null;
  return decodeURIComponent(m[2]);
}

async function inspect(group: string) {
  const db = getSupabaseAdmin();
  const atts: Att[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from("work_report_attachments").select("id,file_url,caption").range(from, from + 999);
    if (error) throw error;
    atts.push(...((data ?? []) as Att[]));
    if (!data || data.length < 1000) break;
  }
  const byPath = new Map<string, Att[]>();
  for (const a of atts) { const p = pathOf(a.file_url); if (p) byPath.set(p, [...(byPath.get(p) ?? []), a]); }

  const objs: Obj[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await db.storage.from(BUCKET).list("", { limit: 1000, offset, sortBy: { column: "name", order: "asc" } });
    if (error) throw error;
    objs.push(...((data ?? []) as Obj[]));
    if (!data || data.length < 1000) break;
  }
  const cutoff = Date.now() - DAYS * 86400000;
  const items: { path: string; size: number; ids: string[] }[] = [];
  for (const o of objs) {
    if (!o.name.startsWith("rpt-") || !o.created_at || new Date(o.created_at).getTime() >= cutoff) continue;
    const rows = byPath.get(o.name) ?? [];
    const g = rows.length ? (plotOf(rows[0].caption) ?? NO_CODE) : NO_CODE;
    if (g === group) items.push({ path: o.name, size: Number(o.metadata?.size ?? 0), ids: rows.map(r => r.id) });
  }
  return items;
}

export async function GET(req: NextRequest) {
  const { error } = await verifyAuth(req, SUPER);
  if (error) return NextResponse.json({ error }, { status: 403 });
  try {
    const out = [];
    for (const g of ALLOWED_GROUPS) {
      const items = await inspect(g);
      out.push({ group: g, photos: items.length, files: items.map(i => ({ path: i.path, size: i.size })) });
    }
    return NextResponse.json({ groups: out, days: DAYS });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "inspect failed" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const { error } = await verifyAuth(req, SUPER);
  if (error) return NextResponse.json({ error }, { status: 403 });
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return NextResponse.json({ error: "missing service key" }, { status: 500 });
  const body = (await req.json().catch(() => ({}))) as { group?: string; expectedCount?: number; verified?: string[] };
  const group = String(body.group ?? "");
  if (!ALLOWED_GROUPS.includes(group)) return NextResponse.json({ error: "กลุ่มนี้ยังไม่อนุญาต" }, { status: 400 });
  try {
    const items = await inspect(group);
    if (body.expectedCount !== items.length) return NextResponse.json({ error: `จำนวนไม่ตรง: หน้าจอ ${body.expectedCount} / ระบบ ${items.length}` }, { status: 409 });
    const verified = new Set(Array.isArray(body.verified) ? body.verified : []);
    const notBacked = items.filter(i => !verified.has(i.path)).length;
    if (notBacked) return NextResponse.json({ error: `ยังไม่ได้ยืนยันว่าสำรองแล้ว ${notBacked} รูป — ไม่ได้ลบรูปใดเลย` }, { status: 409 });
    const db = getSupabaseAdmin();
    let removed = 0; let failed = 0;
    const started = Date.now();
    for (let i = 0; i < items.length; i += 50) {
      if (Date.now() - started > 45000) break; // กันหมดเวลา — กดซ้ำเพื่อทำส่วนที่เหลือ
      const chunk = items.slice(i, i + 50);
      const { data, error: rErr } = await db.storage.from(BUCKET).remove(chunk.map(c => c.path));
      if (rErr) { failed += chunk.length; continue; }
      const gone = new Set((data ?? []).map(d => d.name));
      const okIds = chunk.filter(c => gone.has(c.path)).flatMap(c => c.ids);
      failed += chunk.filter(c => !gone.has(c.path)).length;
      if (okIds.length) await db.from("work_report_attachments").delete().in("id", okIds);
      removed += chunk.filter(c => gone.has(c.path)).length;
    }
    return NextResponse.json({ ok: true, group, removed, failed, remaining: items.length - removed - failed });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "remove failed" }, { status: 500 });
  }
}

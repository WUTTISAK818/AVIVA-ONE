import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import { KNOWN_ACCOUNT_CODES } from "@/lib/gl-accounts";

/** "YYMM" — งวดบัญชี/ภาษี = ปี ค.ศ. 2 หลักท้าย + เดือน 2 หลัก (เช่น ธ.ค. 2026 → "2612") — ไม่ใช่ พ.ศ. */
export function yymm(d: Date = new Date()) {
  return `${String(d.getFullYear()).slice(-2)}${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * เลขที่ใบสำคัญรายวัน เช่น JV-2606-1234
 * หมายเหตุ: ใช้ 4 หลักท้ายของ Date.now() — มีโอกาสชนกันได้ถ้าบันทึกพร้อมกัน
 * ควรย้ายไปใช้ sequence ในฐานข้อมูล (ต้องมี migration) — ยังไม่แก้ในรอบนี้
 */
export function nextJvNumber(d: Date = new Date()) {
  return `JV-${yymm(d)}-${Date.now().toString().slice(-4)}`;
}

export interface JvLineInput {
  account_code: string;
  account_name: string;
  debit: number;
  credit: number;
  description?: string | null;
}

/**
 * บันทึก JV เดียว (header + lines) ลง jv_entries / jv_lines แบบ double-entry
 * รวม logic ที่เคยถูก copy กระจายในหน้า office และ accounting ไว้ที่เดียว
 * คืนค่า jv id (หรือ null ถ้า insert header หรือ lines ล้มเหลว — ถ้า lines พังจะลบ header ทิ้ง ไม่ให้เหลือ JV ไม่มีรายการ)
 *
 * @param db — Supabase client ที่จะใช้ (ค่าเริ่มต้น = client ฝั่งเบราว์เซอร์)
 *             โค้ดฝั่งเซิร์ฟเวอร์ให้ส่ง getSupabaseAdmin() เข้ามา
 */
export async function postJv(params: {
  project_id: string;
  jv_date: string;
  description: string;
  ref_number?: string | null;
  status?: string; // default "posted"
  lines: JvLineInput[];
}, db: SupabaseClient = supabase): Promise<string | null> {
  const total_debit = params.lines.reduce((s, l) => s + Number(l.debit), 0);
  const total_credit = params.lines.reduce((s, l) => s + Number(l.credit), 0);

  // Guard: รายการบัญชีต้องสมดุล (เดบิต = เครดิต) — ป้องกัน JV ไม่ balance ตามหลักบัญชีคู่
  if (Math.round(total_debit * 100) !== Math.round(total_credit * 100)) {
    console.error("postJv: JV ไม่สมดุล — ไม่บันทึก", { total_debit, total_credit, description: params.description });
    return null;
  }

  // Guard: ทุกบรรทัดต้องอ้างเลขบัญชีที่มีจริงในผังบัญชี — กัน code ผี (เช่น 1100 เดิมที่ไม่มีในผังบัญชี)
  const badCodes = params.lines.map((l) => l.account_code).filter((c) => !KNOWN_ACCOUNT_CODES.has(c));
  if (badCodes.length > 0) {
    console.error("postJv: เลขบัญชีไม่มีในผังบัญชี — ไม่บันทึก", { badCodes, description: params.description });
    return null;
  }

  const { data: jv, error: hdrErr } = await db
    .from("jv_entries")
    .insert({
      jv_number: nextJvNumber(new Date(params.jv_date)),
      jv_date: params.jv_date,
      description: params.description,
      ref_number: params.ref_number ?? null,
      status: params.status ?? "posted",
      total_debit,
      total_credit,
      project_id: params.project_id,
    })
    .select("id")
    .single();

  if (hdrErr || !jv) {
    console.error("postJv: บันทึกหัว JV ไม่สำเร็จ", { error: hdrErr?.message, description: params.description });
    return null;
  }

  const { error: linesErr } = await db.from("jv_lines").insert(
    params.lines.map((l, i) => ({
      jv_id: jv.id,
      account_code: l.account_code,
      account_name: l.account_name,
      description: l.description ?? null,
      debit: Number(l.debit),
      credit: Number(l.credit),
      line_order: i + 1,
    }))
  );

  if (linesErr) {
    // ย้อนกลับ: ลบหัว JV ที่เพิ่งสร้าง เพื่อไม่ให้มี JV ค้างที่ไม่มีรายการเดบิต/เครดิต
    console.error("postJv: บันทึกรายการ JV ไม่สำเร็จ — ลบหัว JV ทิ้ง", { error: linesErr.message, jv_id: jv.id });
    const { error: delErr } = await db.from("jv_entries").delete().eq("id", jv.id);
    if (delErr) console.error("postJv: ลบหัว JV ที่ค้างไม่สำเร็จ — ต้องตรวจด้วยมือ", { jv_id: jv.id, error: delErr.message });
    return null;
  }

  return jv.id as string;
}

import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * สถานะ defect ที่ถือว่า "ยังเปิดอยู่" — ตาราง defects มีทั้งแบบตัวพิมพ์ใหญ่ (หน้าก่อสร้าง: Open / In Progress)
 * และแบบตัวพิมพ์เล็ก (คิว QC defect_type='qc_inspection': open / in_progress) ต้องนับรวมทั้งสองแบบ
 */
export const OPEN_DEFECT_STATUSES = ["Open", "In Progress", "open", "in_progress"];

/**
 * นับ defect ที่ยังเปิดอยู่ของบ้านหลังหนึ่ง (ใช้เป็นด่านก่อนส่งตรวจ/อนุมัติงวดผู้รับเหมา)
 * error=true แปลว่าตรวจไม่ได้ — ผู้เรียกต้องถือว่า "ถูกบล็อก" ไม่ใช่ปล่อยผ่าน
 */
export async function countOpenDefects(
  supabase: SupabaseClient,
  houseId: string | null | undefined,
): Promise<{ count: number; error: boolean }> {
  if (!houseId) return { count: 0, error: true };
  const { count, error } = await supabase
    .from("defects")
    .select("*", { count: "exact", head: true })
    .eq("house_id", houseId)
    .in("status", OPEN_DEFECT_STATUSES);
  if (error) return { count: 0, error: true };
  return { count: count ?? 0, error: false };
}

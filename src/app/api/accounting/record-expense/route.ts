import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// ปิดชั่วคราว (committee review v8.30):
// เส้นทางเดิมลง general_ledger ข้างเดียว (มีแต่เครดิต ไม่มีเดบิต) และใช้เลขบัญชีจากผู้เรียกโดยไม่ตรวจผังบัญชี
// → งบไม่สมดุล · ให้ใช้เมนูการเงินบันทึกค่าใช้จ่าย (ลง JV บัญชีคู่ผ่าน postJv) แทน จนกว่าจะเขียนใหม่ให้ถูกต้อง
// โค้ดเดิมดูได้จากประวัติ git ของไฟล์นี้
export async function POST(): Promise<NextResponse<{ error: string }>> {
  return NextResponse.json(
    { error: "ปิดชั่วคราว: กำลังปรับให้ลงบัญชีคู่ถูกต้อง ใช้เมนูการเงินบันทึกค่าใช้จ่ายแทน" },
    { status: 501 }
  );
}

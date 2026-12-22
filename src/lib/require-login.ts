import "server-only";
import { NextRequest, NextResponse } from "next/server";
import { verifyAuth } from "@/lib/api-auth";

// ใช้ใน route ที่อ่าน/เขียนด้วย service role: คืน 401 ถ้าไม่ได้ล็อกอิน, คืน null ถ้าผ่าน
export async function requireLogin(req: Request | NextRequest): Promise<NextResponse | null> {
  const { error } = await verifyAuth(req as NextRequest);
  return error ? NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 }) : null;
}

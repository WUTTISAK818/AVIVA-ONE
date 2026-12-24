// v8.29 — แจ้งรับเงินงวดลูกค้า (Maker: ฝ่ายขาย) → ผู้ตรวจเงินเข้ายืนยัน (Checker: CEO ตามที่ Pom เลือก 24 ธ.ค. 69)
export const PAYMENT_RECEIPT_WORKFLOW = "Payment_Receipt";

/** บทบาทที่เป็นผู้ตรวจเงินเข้าได้ — Pom เลือกให้เป็นตัวเอง (CEO) เท่านั้น
 *  ถ้าจะเพิ่มคน (เช่น COO หรือฝ่ายการเงิน) แก้ที่นี่ที่เดียว (ใช้ทั้งหน้าจอและ /api/payments/verify) */
export const PAYMENT_CHECKER_ROLES = ["ceo"] as const;

export function isPaymentChecker(role?: string | null): boolean {
  return (PAYMENT_CHECKER_ROLES as readonly string[]).includes((role ?? "").toLowerCase().trim());
}

import { NextRequest, NextResponse } from "next/server";
import { verifyAuth } from "@/lib/api-auth";
import { getSupabaseAdmin } from "@/lib/supabase";
import { BANK, CUSTOMER_ADVANCE, KNOWN_ACCOUNT_CODES } from "@/lib/gl-accounts";
import { nextJvNumber } from "@/lib/jv";
import { PAYMENT_RECEIPT_WORKFLOW, isPaymentChecker } from "@/lib/payment-receipt";
import { thaiDateStr } from "@/lib/thai-date";

// v8.29 — ผู้ตรวจเงินเข้า (CEO) ยืนยัน/ตีกลับ งวดลูกค้าที่ฝ่ายขายแจ้งรับเงิน
// ทำที่ server เพราะ: (1) DB trigger ยอมให้เปลี่ยนเป็น paid ได้เฉพาะ service_role
// (2) ลงรายการเงิน + JV ต้องสำเร็จพร้อมกัน ถ้าลงไม่ผ่านต้องคืนสถานะและแจ้งผู้ใช้ ไม่เงียบเหมือนเดิม
export const dynamic = "force-dynamic";

const PROJECT_ID = "aaaaaaaa-0000-0000-0000-000000000001";

type Inst = {
  id: string; lead_id: string | null; name: string | null; amount: number | null; status: string;
  transfer_ref: string | null; transfer_date: string | null; reported_by: string | null; reported_by_user_id: string | null;
};

// วันนี้ตามเวลาไทย — ใช้ thaiDateStr (timeZone ตรง ๆ) ปลอดภัยไม่ว่าเซิร์ฟเวอร์ตั้งโซนเวลาใด
function todayBangkok(): string {
  return thaiDateStr();
}

export async function POST(req: NextRequest) {
  const { user, error: authError } = await verifyAuth(req);
  if (authError || !user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
  const meta = (user.app_metadata ?? {}) as { role?: string; full_name?: string };
  if (!isPaymentChecker(meta.role)) return NextResponse.json({ error: "เฉพาะผู้ตรวจเงินเข้าเท่านั้น" }, { status: 403 });
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return NextResponse.json({ error: "ระบบยืนยันรับเงินยังไม่พร้อม" }, { status: 500 });

  const body = (await req.json().catch(() => ({}))) as { approvalId?: string; action?: string; reason?: string };
  const approvalId = String(body.approvalId ?? "");
  const action = body.action === "approve" ? "approve" : body.action === "reject" ? "reject" : null;
  const reason = String(body.reason ?? "").trim().slice(0, 500);
  if (!/^[0-9a-f-]{36}$/i.test(approvalId) || !action) return NextResponse.json({ error: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  if (action === "reject" && !reason) return NextResponse.json({ error: "ใส่เหตุผลที่ตีกลับ" }, { status: 400 });

  const db = getSupabaseAdmin();
  const { data: log } = await db.from("approval_logs")
    .select("approval_id, workflow_type, source_record_id, action_taken, submitted_by_user_id, amount, source_doc_index")
    .eq("approval_id", approvalId).maybeSingle();
  if (!log || log.workflow_type !== PAYMENT_RECEIPT_WORKFLOW || !log.source_record_id)
    return NextResponse.json({ error: "ไม่พบรายการแจ้งรับเงินนี้" }, { status: 404 });
  if ((log.action_taken ?? "Pending").toLowerCase() !== "pending")
    return NextResponse.json({ error: "รายการนี้ตรวจไปแล้ว — ระบบไม่ทำซ้ำ" }, { status: 409 });
  // Maker-Checker: ผู้แจ้งรับเงินกับผู้ยืนยันต้องเป็นคนละคน
  if (log.submitted_by_user_id && log.submitted_by_user_id === user.id)
    return NextResponse.json({ error: "ผู้แจ้งรับเงินยืนยันรายการของตัวเองไม่ได้" }, { status: 403 });

  const { data: instRow } = await db.from("customer_installments")
    .select("id, lead_id, name, amount, status, transfer_ref, transfer_date, reported_by, reported_by_user_id")
    .eq("id", log.source_record_id).maybeSingle();
  const inst = instRow as Inst | null;
  if (!inst) return NextResponse.json({ error: "ไม่พบงวดเงินนี้" }, { status: 404 });
  if (inst.status !== "pending_verify") return NextResponse.json({ error: "งวดนี้ไม่ได้อยู่ในสถานะรอตรวจแล้ว" }, { status: 409 });

  const { data: me } = await db.from("users").select("full_name").eq("id", user.id).maybeSingle();
  const checker = (me as { full_name?: string } | null)?.full_name ?? meta.full_name ?? user.email ?? "ผู้ตรวจเงินเข้า";
  const now = new Date().toISOString();
  const { data: lead } = inst.lead_id
    ? await db.from("leads").select("customer_name, plot_number").eq("id", inst.lead_id).maybeSingle()
    : { data: null };
  const custName = (lead as { customer_name?: string } | null)?.customer_name ?? "";
  const plot = (lead as { plot_number?: number } | null)?.plot_number;
  const label = `${inst.name ?? "งวด"}${custName ? ` — ${custName}` : ""}${plot ? ` (แปลง ${plot})` : ""}`;
  let reporterEmail: string | null = null;
  if (inst.reported_by_user_id) {
    const { data: u } = await db.from("users").select("email").eq("id", inst.reported_by_user_id).maybeSingle();
    reporterEmail = (u as { email?: string } | null)?.email ?? null;
  }
  const notify = (title: string, message: string, type: string) =>
    db.from("notifications").insert({
      project_id: PROJECT_ID, type, title, message, from_dept: "ผู้บริหาร", to_dept: reporterEmail ? null : "ฝ่ายขาย",
      to_user_email: reporterEmail, is_read: false, record_id: inst.lead_id, link: inst.lead_id ? `/crm?lead=${inst.lead_id}` : "/crm",
    });

  if (action === "reject") {
    const { data: flipped } = await db.from("customer_installments")
      .update({ status: "pending", notes: `ตีกลับ ${todayBangkok()} โดย ${checker}: ${reason}` })
      .eq("id", inst.id).eq("status", "pending_verify").select("id");
    if (!flipped?.length) return NextResponse.json({ error: "งวดนี้ถูกตรวจไปแล้ว" }, { status: 409 });
    await db.from("approval_logs").update({
      action_taken: "Rejected", action_timestamp: now, approver_email: user.email, rejection_comment: reason,
    }).eq("approval_id", approvalId);
    await notify(`ตีกลับการแจ้งรับเงิน — ${label}`, `เหตุผล: ${reason} · แจ้งใหม่พร้อมสลิปที่ถูกต้องได้ในหน้า CRM`, "info");
    return NextResponse.json({ ok: true, action: "rejected" });
  }

  // ── ยืนยันรับเงิน ──
  const amt = Number(inst.amount) || 0;
  if (!(amt > 0)) return NextResponse.json({ error: "งวดนี้ยอดเป็น 0 — ตีกลับให้ฝ่ายขายแก้ยอดก่อน" }, { status: 400 });
  // ยอดที่แจ้งรับเงิน (approval_logs.amount) ต้องตรงกับยอดงวด — กันแก้ยอดงวดหลังแจ้ง หรือแจ้งยอดไม่ตรงสลิป (เทียบระดับสตางค์)
  if (log.amount !== null && log.amount !== undefined && Math.round(Number(log.amount) * 100) !== Math.round(amt * 100))
    return NextResponse.json({ error: `ยอดที่แจ้งรับเงิน (฿${Number(log.amount).toLocaleString("th-TH")}) ไม่ตรงกับยอดงวด (฿${amt.toLocaleString("th-TH")}) — ตีกลับให้ฝ่ายขายแก้ให้ตรงก่อน` }, { status: 400 });
  // วันที่โอนต้องไม่อยู่ในอนาคต (เวลาไทย)
  if (inst.transfer_date && inst.transfer_date.slice(0, 10) > todayBangkok())
    return NextResponse.json({ error: "วันที่โอนอยู่ในอนาคต — ตรวจสลิปและแก้วันที่โอนก่อนยืนยัน" }, { status: 400 });
  const paidDate = inst.transfer_date ?? todayBangkok(); // วันที่ลูกค้าโอนจริง ไม่ใช่วันที่กดปุ่ม
  const { data: claimed } = await db.from("customer_installments")
    .update({ status: "paid", paid_date: paidDate, paid_by: inst.reported_by, verified_by: checker, verified_at: now })
    .eq("id", inst.id).eq("status", "pending_verify").select("id");
  if (!claimed?.length) return NextResponse.json({ error: "งวดนี้ถูกตรวจไปแล้ว" }, { status: 409 });

  const undo = async (msg: string) => {
    await db.from("customer_installments")
      .update({ status: "pending_verify", paid_date: null, paid_by: null, verified_by: null, verified_at: null })
      .eq("id", inst.id).eq("status", "paid");
    return NextResponse.json({ error: msg }, { status: 500 });
  };

  const ref = inst.transfer_ref ? ` (อ้างอิง ${inst.transfer_ref})` : "";
  const { data: ft, error: ftErr } = await db.from("finance_transactions").insert({
    transaction_type: "income", amount: amt, category: "รับชำระงวด/เงินดาวน์",
    description: `รับชำระ ${label}${ref} · ตรวจโดย ${checker}`, approved_by: user.id, project_id: PROJECT_ID,
  }).select("id").single();
  if (ftErr || !ft) return undo("ลงรายการเงินไม่สำเร็จ — ยังไม่ได้ยืนยัน ลองใหม่อีกครั้ง");

  // JV: Dr เงินฝากธนาคาร / Cr เงินรับล่วงหน้าจากลูกค้า (รับรู้รายได้ตอนโอนกรรมสิทธิ์)
  if (!KNOWN_ACCOUNT_CODES.has(BANK.code) || !KNOWN_ACCOUNT_CODES.has(CUSTOMER_ADVANCE.code)) {
    await db.from("finance_transactions").delete().eq("id", ft.id);
    return undo("ผังบัญชีไม่ครบ — ยังไม่ได้ยืนยัน");
  }
  const { data: jv, error: jvErr } = await db.from("jv_entries").insert({
    jv_number: nextJvNumber(new Date(paidDate)), jv_date: paidDate,
    description: `รับชำระ ${label}`, ref_number: inst.transfer_ref, status: "posted",
    total_debit: amt, total_credit: amt, project_id: PROJECT_ID, approved_by: user.id, approved_at: now,
  }).select("id").single();
  if (jvErr || !jv) {
    await db.from("finance_transactions").delete().eq("id", ft.id);
    return undo("ลงสมุดบัญชี (JV) ไม่สำเร็จ — ยังไม่ได้ยืนยัน ลองใหม่อีกครั้ง");
  }
  const { error: lineErr } = await db.from("jv_lines").insert([
    { jv_id: jv.id, account_code: BANK.code, account_name: BANK.name, description: custName || null, debit: amt, credit: 0, line_order: 1 },
    { jv_id: jv.id, account_code: CUSTOMER_ADVANCE.code, account_name: CUSTOMER_ADVANCE.name, description: inst.name, debit: 0, credit: amt, line_order: 2 },
  ]);
  if (lineErr) {
    await db.from("jv_entries").delete().eq("id", jv.id);
    await db.from("finance_transactions").delete().eq("id", ft.id);
    return undo("ลงรายการบัญชี (JV) ไม่สำเร็จ — ยังไม่ได้ยืนยัน ลองใหม่อีกครั้ง");
  }

  await db.from("approval_logs").update({
    action_taken: "Approved", action_timestamp: now, approver_email: user.email,
  }).eq("approval_id", approvalId);
  await db.from("audit_log").insert({
    module: "finance", action: "payment_verified", record_id: inst.lead_id,
    description: `ยืนยันรับเงิน ${label} ฿${amt.toLocaleString("th-TH")} โอน ${paidDate}${ref} · แจ้งโดย ${inst.reported_by ?? "-"} · ตรวจโดย ${checker}`,
    performed_by: checker, performed_by_role: meta.role ?? null,
  });
  await notify(`ยืนยันรับเงินแล้ว — ${label}`, `฿${amt.toLocaleString("th-TH")} · โอน ${paidDate} · ลงบัญชีแล้ว`, "success");
  return NextResponse.json({ ok: true, action: "approved", jv_id: jv.id });
}

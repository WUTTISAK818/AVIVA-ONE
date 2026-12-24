"use client";

import { useState, useEffect, useMemo, useRef } from "react";
import { BadgeCheck, X, Clock, CheckCircle, XCircle, AlertTriangle, FileText, HardHat, Package, DollarSign, ChevronDown, ChevronUp, Home, Search, Filter } from "lucide-react";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import GlassCard from "@/components/GlassCard";
import SectionHeader from "@/components/SectionHeader";
import clsx from "clsx";
import { defaultInstallments } from "@/lib/payment-plan";
import { useCurrentUser } from "@/lib/user-context";
import { useFocusHighlight } from "@/lib/use-focus-highlight";
import { createNotification } from "@/lib/notify";
import { logAction } from "@/lib/audit";
import { SLA_DAYS, calcSlaDueAt, summarizeApproval } from "@/lib/approval-matrix";
import ApprovalRouteBar from "@/components/ApprovalRouteBar";
import ApprovalVerifyModal, { type VerifyLog } from "@/components/ApprovalVerifyModal";
import WorkflowTimeline from "@/components/WorkflowTimeline";
import { logWorkflowEvent, createWorkQueue, closeWorkQueue, notifyPush, notifyContractor, resolveApprovalQueue } from "@/lib/workflow-events";
import { finalizeSale, checkSaleReady } from "@/lib/sales-finalize";
import { executeMergeRequest, parseMergeCodes, LEAD_MERGE_WORKFLOW } from "@/lib/lead-merge";
import { thaiDateStr } from "@/lib/thai-date";
import { countOpenDefects } from "@/lib/defects";
import { broadcastCelebration } from "@/lib/celebrate";
import LeadEditReviewPanel from "@/components/LeadEditReviewPanel";
import { PAYMENT_RECEIPT_WORKFLOW, isPaymentChecker } from "@/lib/payment-receipt";
import { authFetch } from "@/lib/auth-fetch";
import { toSignedUrl } from "@/lib/storage";

const PROJECT_ID = "aaaaaaaa-0000-0000-0000-000000000001";

type MainTab = "approvals" | "registry";

interface ApprovalLog {
  id: string;
  approval_id: string;
  workflow_type: string;
  source_doc_index: string | null;
  source_record_id: string | null;
  current_approver_role: string;
  action_taken: string;
  amount: number | null;
  sla_due_at: string | null;
  assigned_to_name: string | null;
  approver_email: string | null;
  action_timestamp: string | null;
  created_at: string;
  notes: string | null;
  escalated_at?: string | null;
  escalation_count?: number;
  escalated_to_role?: string | null;
}

interface CustomerInstallment {
  id: string;
  lead_id: string;
  installment_no: number;
  name: string;
  amount: number;
  due_date: string | null;
  paid_date: string | null;
  status: string;
  payment_method: string | null;
  receipt_number: string | null;
  customer_name?: string;
  house_number?: string | null;
}

const WORKFLOW_CONFIG: Record<string, { label: string; icon: typeof BadgeCheck; color: string; bg: string; border: string }> = {
  Installment_Review: {
    label: "ตรวจงวดงาน",
    icon: HardHat,
    color: "text-orange-400",
    bg: "bg-orange-500/10",
    border: "border-orange-500/20",
  },
  Material_Purchase: {
    label: "จัดซื้อวัสดุ",
    icon: Package,
    color: "text-blue-400",
    bg: "bg-blue-500/10",
    border: "border-blue-500/20",
  },
  Document_Approval: {
    label: "อนุมัติเอกสาร",
    icon: FileText,
    color: "text-purple-400",
    bg: "bg-purple-500/10",
    border: "border-purple-500/20",
  },
  Finance_Approval: {
    label: "อนุมัติรายจ่าย",
    icon: DollarSign,
    color: "text-yellow-400",
    bg: "bg-yellow-500/10",
    border: "border-yellow-500/20",
  },
  Leave_Request: {
    label: "เป็นการลา",
    icon: BadgeCheck,
    color: "text-teal-400",
    bg: "bg-teal-500/10",
    border: "border-teal-500/20",
  },
};

const ACTION_CONFIG: Record<string, { label: string; color: string; bg: string }> = {
  Pending:  { label: "รออนุมัติ", color: "text-yellow-400", bg: "bg-yellow-500/20" },
  Approved: { label: "อนุมัติแล้ว", color: "text-green-400",  bg: "bg-green-500/20"  },
  Rejected: { label: "ปฏิเสธ",    color: "text-red-400",    bg: "bg-red-500/20"    },
};

const WORKFLOW_LABELS: Record<string, string> = {
  Installment_Review: "ตรวจงวดงาน",
  Material_Purchase:  "จัดซื้อวัสดุ",
  Document_Approval:  "เอกสาร",
  Finance_Approval:   "การเงิน",
  Leave_Request:      "การลา",
  Booking_Deposit:    "เงินจอง",
  Contract_Approval:  "สัญญา",
  Lead_Merge:         "รวมลูกค้าซ้ำ",
  Payment_Receipt:    "ตรวจเงินเข้า",
};

// รองรับสถานะที่บันทึกมาแบบตัวพิมพ์เล็ก/ใหญ่ปนกัน (ข้อมูลเก่าบางชุดเป็น pending/approved)
const normAction = (a: string | null): "Pending" | "Approved" | "Rejected" => {
  const s = (a ?? "").toLowerCase();
  return s === "approved" ? "Approved" : s === "rejected" ? "Rejected" : "Pending";
};

// ตารางต้นทางของแต่ละ workflow — ใช้ดึงรายละเอียดจริงมาแสดงก่อนอนุมัติ
const SOURCE_TABLE: Record<string, string> = {
  Material_Purchase:  "purchase_orders",
  Finance_Approval:   "approvals",
  Leave_Request:      "leave_requests",
  Document_Approval:  "documents",
  Installment_Review: "contractor_installments",
  Booking_Deposit:    "leads",
  Contract_Approval:  "leads",
  Payment_Receipt:    "customer_installments",
};

const str = (v: unknown): string | undefined =>
  (v === null || v === undefined || v === "") ? undefined : String(v);
const baht = (v: unknown): string | undefined =>
  (v === null || v === undefined) ? undefined : `฿${Number(v).toLocaleString("th-TH")}`;


function slaDaysLeft(sla_due_at: string | null): number | null {
  if (!sla_due_at) return null;
  const ms = new Date(sla_due_at).getTime() - Date.now();
  return Math.ceil(ms / 86400000);
}

function SlaChip({ sla_due_at, action }: { sla_due_at: string | null; action: string }) {
  if (action !== "Pending" || !sla_due_at) return null;
  const days = slaDaysLeft(sla_due_at);
  if (days === null) return null;
  const urgent = days <= 1;
  const warn = days <= 3;
  return (
    <span className={clsx(
      "text-[9px] px-1.5 py-0.5 rounded-full font-bold border flex-shrink-0",
      urgent ? "bg-red-500/20 text-red-400 border-red-500/30 animate-pulse"
             : warn ? "bg-yellow-500/20 text-yellow-400 border-yellow-500/30"
                    : "bg-aviva-bg/60 text-aviva-secondary border-aviva-gold/10"
    )}>
      SLA {days >= 0 ? `${days}d` : `เกิน ${Math.abs(days)}d`}
    </span>
  );
}

function DetailRow({ label, value }: { label: string; value: string | undefined }) {
  if (!value) return null;
  return (
    <div className="flex justify-between gap-3 text-xs">
      <span className="text-aviva-secondary flex-shrink-0">{label}</span>
      <span className="text-aviva-text text-right break-words">{value}</span>
    </div>
  );
}

function ItemsList({ items }: { items: unknown }) {
  let arr: Record<string, unknown>[] = [];
  if (Array.isArray(items)) {
    arr = items as Record<string, unknown>[];
  } else if (typeof items === "string" && items.trim()) {
    try {
      const p: unknown = JSON.parse(items);
      if (Array.isArray(p)) arr = p as Record<string, unknown>[];
      else return <DetailRow label="รายการ" value={items} />;
    } catch {
      return <DetailRow label="รายการ" value={items} />;
    }
  }
  if (arr.length === 0) return null;
  return (
    <div className="pt-1.5 border-t border-aviva-gold/10 mt-1.5">
      <p className="text-[11px] text-aviva-secondary mb-1">รายการ ({arr.length})</p>
      <div className="space-y-1">
        {arr.map((it, i) => {
          const name = str(it.name ?? it.item ?? it.description) ?? `รายการ ${i + 1}`;
          const qty = it.qty ?? it.quantity;
          const price = it.price ?? it.amount ?? it.total;
          return (
            <div key={i} className="flex justify-between gap-2 text-[11px] text-aviva-text">
              <span className="truncate">{name}{qty !== undefined && qty !== null ? ` ×${String(qty)}` : ""}</span>
              {baht(price) && <span className="text-aviva-gold flex-shrink-0">{baht(price)}</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ดึงข้อมูลจริงจากตารางต้นทางตาม workflow_type + source_record_id มาแสดงก่อนอนุมัติ
/** เตือนยอดที่ "ผ่านระบบไปแล้วแต่ดูไม่สมเหตุผล" ให้เห็นตอนเปิดดูย้อนหลัง
 *  ที่เจอจริง (9 ต.ค. 69): แปลง 15 และ 7 อนุมัติเงินจอง ฿0 และไม่เคยบันทึกเงินจอง ·
 *  แปลง 16 บันทึกราคาขาย ฿50,000 ทั้งที่โอนกรรมสิทธิ์แล้ว (น่าจะใส่ยอดเงินจองผิดช่อง)
 *  ตัวเลขพวกนี้ไหลไปรายงานรายได้ จึงต้องสะดุดตาแทนที่จะเงียบ */
function AmountWarnings({ row, logAmount }: { row: Record<string, unknown>; logAmount: number | null }) {
  const warnings: string[] = [];
  const deposit = row.booking_deposit;
  const price = Number(row.contract_price ?? 0);

  if (deposit === null || deposit === undefined)
    warnings.push("ไม่เคยบันทึก “เงินจองที่รับจริง” — ใบจองและงวดแรกของตารางผ่อนจะใช้ค่าตั้งต้นแทนยอดจริง");
  if (logAmount !== null && Number(logAmount) === 0)
    warnings.push("คำขออนุมัตินี้ยื่นมาด้วยยอด ฿0");
  if (price > 0 && price < 100000)
    warnings.push(`ราคาขายที่บันทึกไว้คือ ฿${price.toLocaleString("th-TH")} ซึ่งต่ำผิดปกติสำหรับบ้านหนึ่งหลัง — อาจใส่ยอดเงินจองผิดช่อง`);
  if (!row.contract_price && String(row.status ?? "") !== "New Lead")
    warnings.push("ยังไม่ได้บันทึกราคาขายที่ตกลง ทั้งที่ลูกค้าเดินเรื่องไปแล้ว");

  if (warnings.length === 0) return null;
  return (
    <div className="mt-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 space-y-1">
      <p className="text-[11px] font-bold text-amber-300">⚠️ ตัวเลขที่ควรตรวจซ้ำ</p>
      {warnings.map((w) => <p key={w} className="text-[11px] text-amber-200/90 leading-relaxed">• {w}</p>)}
    </div>
  );
}

function SourceDetail({ log }: { log: ApprovalLog }) {
  const [row, setRow] = useState<Record<string, unknown> | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const table = SOURCE_TABLE[log.workflow_type];
    if (!table || !log.source_record_id) { setLoading(false); return; }
    let active = true;
    supabase.from(table).select("*").eq("id", log.source_record_id).maybeSingle()
      .then(({ data }) => {
        if (!active) return;
        setRow((data as Record<string, unknown> | null) ?? null);
        setLoading(false);
      });
    return () => { active = false; };
  }, [log]);

  if (loading) return <div className="h-16 rounded-xl bg-aviva-bg/50 animate-pulse" />;
  if (!row) return (
    <p className="text-[11px] text-aviva-secondary bg-aviva-bg/50 rounded-xl px-3 py-2.5">
      ไม่พบข้อมูลต้นทาง (เป็นรายการเก่า/เดโม) — ใช้ข้อมูลสรุปด้านบนประกอบการพิจารณา
    </p>
  );

  const wt = log.workflow_type;
  const fileUrl = str(row.file_url);

  return (
    <div className="bg-aviva-bg rounded-xl p-4 space-y-1.5">
      <p className="text-xs font-semibold text-aviva-secondary/70 mb-1">รายละเอียดคำขอ</p>
      {wt === "Material_Purchase" && <>
        <DetailRow label="เลขที่ PO" value={str(row.po_number)} />
        <DetailRow label="ผู้ขาย" value={str(row.supplier_name)} />
        <DetailRow label="ยอดรวม" value={baht(row.total_amount)} />
        <DetailRow label="ผู้ขอ" value={str(row.requested_by)} />
        <DetailRow label="หมายเหตุ" value={str(row.notes)} />
        <ItemsList items={row.items} />
      </>}
      {wt === "Finance_Approval" && <>
        <DetailRow label="โมดูล" value={str(row.module)} />
        <DetailRow label="รายละเอียด" value={str(row.description)} />
        <DetailRow label="ยอดเงิน" value={baht(row.amount)} />
        <DetailRow label="ผู้ขอ" value={str(row.requested_by)} />
        <DetailRow label="หมายเหตุ" value={str(row.note)} />
      </>}
      {wt === "Leave_Request" && <>
        <DetailRow label="พนักงาน" value={str(row.employee_name)} />
        <DetailRow label="ฝ่าย" value={str(row.employee_dept)} />
        <DetailRow label="ประเภทลา" value={str(row.leave_type)} />
        <DetailRow label="ช่วงวันที่" value={`${str(row.date_from) ?? "?"} – ${str(row.date_to) ?? "?"}`} />
        <DetailRow label="จำนวนวัน" value={row.days_count != null ? `${String(row.days_count)} วัน` : undefined} />
        <DetailRow label="เหตุผล" value={str(row.reason)} />
      </>}
      {wt === "Document_Approval" && <>
        <DetailRow label="ชื่อเอกสาร" value={str(row.name)} />
        <DetailRow label="หมวด" value={str(row.category)} />
        <DetailRow label="เลขที่" value={str(row.doc_number)} />
        <DetailRow label="คำอธิบาย" value={str(row.description)} />
        <DetailRow label="ผู้อัปโหลด" value={str(row.uploaded_by)} />
        {fileUrl && <a href={fileUrl} target="_blank" rel="noopener noreferrer"
          className="flex items-center gap-1.5 text-xs text-aviva-gold underline pt-1"><FileText size={12} /> เปิดไฟล์เอกสาร</a>}
      </>}
      {wt === "Installment_Review" && <>
        <DetailRow label="งวดที่" value={str(row.installment_no)} />
        <DetailRow label="ชื่องวด" value={str(row.name)} />
        <DetailRow label="ค่าแรง" value={baht(row.labor_cost)} />
        <DetailRow label="ค่าวัสดุ" value={baht(row.material_cost)} />
        <DetailRow label="ยอดรวม" value={baht(row.amount)} />
        <DetailRow label="ผู้ตั้งงวด" value={str(row.created_by_name)} />
        <DetailRow label="หมายเหตุช่าง" value={str(row.contractor_notes)} />
      </>}
      {wt === PAYMENT_RECEIPT_WORKFLOW && <>
        <DetailRow label="งวด" value={str(row.name)} />
        <DetailRow label="ยอด" value={baht(row.amount)} />
        <DetailRow label="วันที่ลูกค้าโอน" value={str(row.transfer_date)} />
        <DetailRow label="เลขอ้างอิง" value={str(row.transfer_ref)} />
        <DetailRow label="แจ้งโดย" value={str(row.reported_by)} />
        <DetailRow label="สถานะงวด" value={row.status === "pending_verify" ? "รอตรวจเงินเข้า" : str(row.status)} />
        {typeof row.slip_url === "string" && row.slip_url && <SignedLink url={row.slip_url} label="เปิดสลิปโอนเงิน" />}
      </>}
      {(wt === "Booking_Deposit" || wt === "Contract_Approval") && <>
        <DetailRow label="ลูกค้า" value={str(row.customer_name)} />
        <DetailRow label="แปลง" value={str(row.plot_number)} />
        <DetailRow label="เบอร์โทร" value={str(row.phone)} />
        {/* "งบ/ราคา" เดิมกำกวม — แยกเป็นราคาขายจริง กับงบลูกค้าที่เป็นแค่ข้อมูลคัดกรอง */}
        <DetailRow label="ราคาขายที่ตกลง" value={row.contract_price ? baht(row.contract_price) : "ยังไม่ระบุ"} />
        <DetailRow label="เงินจองที่รับจริง" value={row.booking_deposit != null ? baht(row.booking_deposit) : "ยังไม่บันทึก"} />
        {Number(row.budget) > 0 && <DetailRow label="งบประมาณลูกค้า (อ้างอิง)" value={baht(row.budget)} />}
        <DetailRow label="สถานะ" value={str(row.status)} />
        <AmountWarnings row={row} logAmount={log.amount} />
      </>}
    </div>
  );
}

// เปิดไฟล์ใน bucket ส่วนตัวด้วย signed URL (ลิงก์สาธารณะเปิดไม่ได้ — "Bucket not found")
function SignedLink({ url, label }: { url: string; label: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button type="button" disabled={busy}
      onClick={async (e) => { e.stopPropagation(); setBusy(true); const u = await toSignedUrl(url); setBusy(false); if (u) window.open(u, "_blank", "noopener"); }}
      className="flex items-center gap-1.5 text-xs text-aviva-gold underline pt-1 disabled:opacity-50">
      <FileText size={12} /> {busy ? "กำลังเปิด..." : label}
    </button>
  );
}

function ApprovalsContent() {
  const user = useCurrentUser();
  useFocusHighlight();
  const [logs, setLogs] = useState<ApprovalLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [filterType, setFilterType] = useState<"all" | string>("all");
  const [filterAction, setFilterAction] = useState<"all" | "Pending" | "Approved" | "Rejected">("Pending");
  const [search, setSearch] = useState("");
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [detail, setDetail] = useState<ApprovalLog | null>(null);
  const [verifyLog, setVerifyLog] = useState<ApprovalLog | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const pendingCount = logs.filter(l => normAction(l.action_taken) === "Pending").length;

  const PAGE_SIZE = 50;

  const fetchLogs = async () => {
    setLoading(true);
    const { data } = await supabase
      .from("approval_logs")
      .select("*")
      .order("created_at", { ascending: false }).limit(300)
      .limit(PAGE_SIZE);
    // ตาราง approval_logs ใช้ PK ชื่อ approval_id (ไม่มีคอลัมน์ id) — map ให้โค้ดที่อ้าง id ทำงานต่อได้
    const newLogs = ((data ?? []) as ApprovalLog[]).map(l => ({ ...l, id: l.approval_id }));
    setLogs(newLogs);
    setHasMore(newLogs.length === PAGE_SIZE);
    setLoading(false);
  };

  const loadMore = async () => {
    setLoadingMore(true);
    const { data } = await supabase
      .from("approval_logs")
      .select("*")
      .order("created_at", { ascending: false }).limit(300)
      .range(logs.length, logs.length + PAGE_SIZE - 1);
    const more = ((data ?? []) as ApprovalLog[]).map(l => ({ ...l, id: l.approval_id }));
    setLogs(prev => [...prev, ...more]);
    setHasMore(more.length === PAGE_SIZE);
    setLoadingMore(false);
  };

  useEffect(() => { fetchLogs(); }, []);

  const filtered = useMemo(() => {
    return logs.filter(l => {
      if (filterType !== "all" && l.workflow_type !== filterType) return false;
      if (filterAction !== "all" && normAction(l.action_taken) !== filterAction) return false;
      if (search && !(l.source_doc_index ?? "").toLowerCase().includes(search.toLowerCase())) return false;
      return true;
    });
  }, [logs, filterType, filterAction, search]);

  /** คืน true เมื่อบันทึกผลอนุมัติ/ปฏิเสธได้จริง (false = ไม่ได้ทำอะไร) */
  const handleApprove = async (log: ApprovalLog, approved: boolean, commentArg?: string): Promise<boolean> => {
    if (!user) return false;
    setProcessingId(log.id);
    const action = approved ? "Approved" : "Rejected";
    const note = commentArg ?? notes[log.id] ?? null;

    // v8.29 — ใบแจ้งรับเงินงวด: ยืนยัน/ตีกลับที่ server (ลงรายการเงิน + JV พร้อมกัน ถ้าไม่ผ่านจะไม่ยืนยัน)
    if (log.workflow_type === PAYMENT_RECEIPT_WORKFLOW) {
      if (!isPaymentChecker(user.role)) {
        setProcessingId(null);
        alert("ใบแจ้งรับเงินตรวจได้เฉพาะผู้ตรวจเงินเข้า");
        return false;
      }
      if (!approved && !(note ?? "").trim()) {
        setProcessingId(null);
        alert("ใส่เหตุผลที่ตีกลับก่อน");
        return false;
      }
      const res = await authFetch("/api/payments/verify", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approvalId: log.id, action: approved ? "approve" : "reject", reason: note ?? "" }),
      }).catch(() => null);
      const out = res ? await res.json().catch(() => ({})) as { error?: string } : { error: "เชื่อมต่อไม่ได้ ลองใหม่อีกครั้ง" };
      setProcessingId(null);
      setDetail(null);
      if (!res || !res.ok) {
        alert(out.error ?? "ทำรายการไม่สำเร็จ");
        fetchLogs();
        return false;
      }
      fetchLogs();
      return true;
    }

    // v8.30: ปิดการขายต้องมีราคาตามสัญญา + วันโอนจริง — ตรวจก่อนบันทึกผลอนุมัติ
    if (approved && log.workflow_type === "Contract_Approval" && log.source_record_id) {
      const ready = await checkSaleReady(log.source_record_id);
      if (!ready.ok) {
        setProcessingId(null);
        alert(`ยังอนุมัติปิดการขายไม่ได้: ${ready.reason}`);
        return false;
      }
    }

    // CRITICAL: Check for open defects before approving (Phase 1 fix)
    // v8.13: ย้ายมาตรวจ "ก่อน" บันทึกผล — เดิมตรวจหลังบันทึก approval_logs เป็น Approved ไปแล้ว
    // ระบบจึงขึ้นว่า "ไม่สามารถอนุมัติ" ทั้งที่ใบถูกบันทึกเป็นอนุมัติแล้วจริง
    if (approved && log.workflow_type === "Installment_Review" && log.source_record_id) {
      // v8.30: เดิมอ่านตาราง qc_defects (ไม่มีจริง) และไม่สนใจ error → ด่านนี้ไม่เคยบล็อก
      // ตอนนี้นับจากตาราง defects ของบ้านหลังนั้น (ทุกแบบสถานะที่ยังเปิด) · ตรวจไม่ได้ = บล็อกไว้ก่อน
      const { data: instRow, error: instErr } = await supabase
        .from("contractor_installments")
        .select("house_id")
        .eq("id", log.source_record_id)
        .maybeSingle();
      const gate = instErr || !instRow?.house_id
        ? { count: 0, error: true }
        : await countOpenDefects(supabase, instRow.house_id as string);
      if (gate.error) {
        setProcessingId(null);
        alert("ตรวจสอบรายการ Defect ของบ้านหลังนี้ไม่สำเร็จ — ยังอนุมัติไม่ได้ กรุณาลองใหม่อีกครั้ง");
        return false;
      }
      if (gate.count > 0) {
        setProcessingId(null);
        alert(`ไม่สามารถอนุมัติ — บ้านหลังนี้มี Defect ที่ยังเปิดอยู่ ${gate.count} รายการ\nกรุณาปิด Defect ทั้งหมดก่อนอนุมัติงวดงาน`);
        return false;
      }
    }

    // Update the approval log (เก็บเหตุผลใน rejection_comment เฉพาะตอนปฏิเสธ — approval_logs ไม่มีคอลัมน์ notes)
    // v8.13: อัปเดตได้เฉพาะรายการที่ "ยังรออนุมัติ" — เดิมไม่มีเงื่อนไขนี้ กดอนุมัติรายการเดิมซ้ำได้
    // แล้วขั้นตอนหลังอนุมัติทั้งชุดทำงานซ้ำ (เจอจริง 16 พ.ย. 69: คำขอรวมใบซ้ำ CRM-0452 / CRM-0297
    // ถูกอนุมัติ 2 รอบห่างกัน ~10 วินาที แจ้งพนักงานซ้ำ 2 ครั้ง · เอกสารชนิดอื่นเสี่ยงลงบัญชี/สร้างงวดซ้ำ)
    // ใช้เงื่อนไขเดียวกับแท็บอนุมัติในหน้าสำนักงาน (office/ApprovalsContent)
    const { data: changed, error: updErr } = await supabase.from("approval_logs").update({
      action_taken: action,
      action_timestamp: new Date().toISOString(),
      approver_email: user.email,
      ...(approved ? {} : { rejection_comment: note }),
    }).eq("approval_id", log.id)
      .or("action_taken.is.null,action_taken.eq.Pending,action_taken.eq.pending")
      .select("approval_id");
    if (updErr) {
      // เช่น โดน Maker-Checker ระดับ DB บล็อก (ผู้อนุมัติ = ผู้ยื่นคำขอ)
      setProcessingId(null);
      alert("ไม่สามารถดำเนินการได้: " + updErr.message);
      return false;
    }
    if (!changed || changed.length === 0) {
      setProcessingId(null);
      setDetail(null);
      alert("รายการนี้ถูกอนุมัติ/ปฏิเสธไปแล้ว — ระบบไม่ทำซ้ำ (กันแจ้งเตือนและลงบัญชีซ้ำ)");
      fetchLogs();
      return false;
    }

    // แผนกของ "ผู้ขอ" เพื่อแจ้งผลกลับให้ถูกคน (เลิก broadcast to_dept=null)
    // หาจากผู้ยื่นคำขอจริง (submitted_by_user_id → users.email → employees.department) ก่อน
    // ถ้าไม่มี (เรคคอร์ดเก่า) ใช้แผนกประจำของชนิดเอกสารเป็น fallback
    const REQUESTER_DEPT: Record<string, string> = {
      Material_Purchase: "ฝ่ายก่อสร้าง",
      Installment_Review: "ฝ่ายก่อสร้าง",
      Finance_Approval: "ฝ่ายการเงิน",
      Purchase_Request: "ฝ่ายการเงิน",
      Marketing_Budget: "ฝ่ายการตลาด",
    };
    let requesterDept: string | null = null;
    const submitterId = (log as { submitted_by_user_id?: string | null }).submitted_by_user_id;
    if (submitterId) {
      const { data: su } = await supabase.from("users").select("email").eq("id", submitterId).maybeSingle();
      const semail = (su as { email?: string } | null)?.email;
      if (semail) {
        const { data: emp } = await supabase.from("employees").select("department").ilike("email", semail).maybeSingle();
        requesterDept = (emp as { department?: string } | null)?.department ?? null;
      }
    }
    const targetDept = requesterDept ?? REQUESTER_DEPT[log.workflow_type];

    // Cascade logic based on workflow type
    if (log.workflow_type === "Installment_Review") {
      const byName = user.full_name ?? user.email;

      // (ตรวจ QC defects ที่ยังเปิดอยู่ ย้ายไปทำก่อนบันทึกผลอนุมัติแล้ว — v8.13)

      // Resolve the contractor linked to this installment's house (for LINE/SMS).
      let contractorRef: string | null = null;
      if (log.source_record_id) {
        const instRow = (await supabase.from("contractor_installments").select("house_id").eq("id", log.source_record_id).maybeSingle()).data as { house_id?: string } | null;
        if (instRow?.house_id) {
          const houseRow = (await supabase.from("houses").select("contractor_line_id").eq("id", instRow.house_id).maybeSingle()).data as { contractor_line_id?: string } | null;
          contractorRef = houseRow?.contractor_line_id ?? null;
        }
      }
      if (approved) {
        // Approve installment in contractor_installments
        if (log.source_record_id) {
          await supabase.from("contractor_installments")
            .update({ status: "approved", approved_by: byName, approved_at: new Date().toISOString() })
            .eq("id", log.source_record_id);
          // Phase 1 — close manager queue, route the task on to Finance (fixes "อนุมัติแล้วค้าง")
          await closeWorkQueue(log.source_record_id, "manager", byName);
          await logWorkflowEvent({
            workflowType: "Installment_Review",
            sourceRecordId: log.source_record_id,
            docIndex: log.source_doc_index,
            eventType: "approved",
            stageFrom: "in_review",
            stageTo: "approved",
            actorName: byName,
            actorRole: user.isAdmin ? "admin" : "manager",
            routedToRole: "finance",
            routedToName: "ฝ่ายการเงิน",
            amount: log.amount ?? null,
          });
          await createWorkQueue({
            workflowType: "Installment_Review",
            sourceRecordId: log.source_record_id,
            docIndex: log.source_doc_index,
            title: `จ่ายเงินงวดงาน: ${log.source_doc_index ?? ""}`,
            amount: log.amount ?? null,
            assignedRole: "finance",
            slaDueAt: calcSlaDueAt("Installment_Review"),
          });
          notifyPush("ฝ่ายการเงิน", "งวดงานรอจ่ายเงิน", log.source_doc_index ?? "", "/construction", `inst-${log.source_record_id}`);
          notifyContractor(contractorRef, "approved", log.source_doc_index ?? undefined);
        }
        await createNotification({
          type: "success",
          title: "อนุมัติงวดงานแล้ว",
          message: log.source_doc_index ?? "",
          from_dept: "ฝ่ายอนุมัติ",
          to_dept: "ฝ่ายการเงิน",
        });
      } else {
        if (log.source_record_id) {
          await supabase.from("contractor_installments")
            .update({ status: "rejected" })
            .eq("id", log.source_record_id);
          // Phase 1 — close manager queue, route back to engineering
          await closeWorkQueue(log.source_record_id, "manager", byName);
          await logWorkflowEvent({
            workflowType: "Installment_Review",
            sourceRecordId: log.source_record_id,
            docIndex: log.source_doc_index,
            eventType: "rejected",
            stageFrom: "in_review",
            stageTo: "rejected",
            actorName: byName,
            actorRole: user.isAdmin ? "admin" : "manager",
            routedToRole: "engineer",
            conditionNote: note ?? undefined,
            amount: log.amount ?? null,
          });
          notifyPush("ฝ่ายก่อสร้าง", "งวดงานถูกตีกลับ", log.source_doc_index ?? "", "/construction", `inst-${log.source_record_id}`);
          notifyContractor(contractorRef, "rejected", note ?? undefined);
        }
        await createNotification({
          type: "info",
          title: "ปฏิเสธงวดงาน",
          message: log.source_doc_index ?? "",
          from_dept: "ฝ่ายอนุมัติ",
          to_dept: targetDept,
        });
      }
    } else if (log.workflow_type === "Material_Purchase") {
      const byName = user.full_name ?? user.email;
      if (log.source_record_id) {
        await supabase.from("purchase_orders")
          .update({ status: approved ? "approved" : "rejected" })
          .eq("id", log.source_record_id);
        await closeWorkQueue(log.source_record_id, "manager", byName);
      }
      if (approved) {
        await logWorkflowEvent({
          workflowType: "Material_Purchase",
          sourceRecordId: log.source_record_id ?? "",
          docIndex: log.source_doc_index,
          eventType: "approved",
          stageFrom: "pending",
          stageTo: "approved",
          actorName: byName,
          actorRole: user.isAdmin ? "admin" : "manager",
          routedToRole: "finance",
          routedToName: "ฝ่ายการเงิน",
          amount: log.amount ?? null,
        });
        await createWorkQueue({
          workflowType: "Material_Purchase",
          sourceRecordId: log.source_record_id ?? "",
          docIndex: log.source_doc_index ?? "",
          title: `จ่ายเงินจัดซื้อ: ${log.source_doc_index ?? ""}`,
          amount: log.amount ?? null,
          assignedRole: "finance",
          slaDueAt: calcSlaDueAt("Material_Purchase"),
        });
        notifyPush("ฝ่ายการเงิน", "คำขอซื้อรอจ่ายเงิน", log.source_doc_index ?? "", "/approvals", `po-${log.source_record_id}`);
      } else {
        await logWorkflowEvent({
          workflowType: "Material_Purchase",
          sourceRecordId: log.source_record_id ?? "",
          docIndex: log.source_doc_index,
          eventType: "rejected",
          stageFrom: "pending",
          stageTo: "rejected",
          actorName: byName,
          actorRole: user.isAdmin ? "admin" : "manager",
          conditionNote: note ?? undefined,
          amount: log.amount ?? null,
        });
        notifyPush("ฝ่ายก่อสร้าง", "คำขอซื้อถูกปฏิเสธ", log.source_doc_index ?? "", "/construction", `po-${log.source_record_id}`);
      }
      await createNotification({
        type: approved ? "success" : "info",
        title: approved ? "อนุมัติสั่งซื้อแล้ว" : "ปฏิเสธสั่งซื้อ",
        message: log.source_doc_index ?? "",
        from_dept: "ฝ่ายอนุมัติ",
        to_dept: approved ? "ฝ่ายการเงิน" : targetDept,
      });
    } else if (log.workflow_type === "Document_Approval") {
      const byName = user.full_name ?? user.email;
      if (log.source_record_id) {
        await supabase.from("documents")
          .update({
            status: approved ? "approved" : "rejected",
            approved_by: byName,
          })
          .eq("id", log.source_record_id);
        await closeWorkQueue(log.source_record_id, "manager", byName);
      }
      await logWorkflowEvent({
        workflowType: "Document_Approval",
        sourceRecordId: log.source_record_id ?? "",
        docIndex: log.source_doc_index,
        eventType: approved ? "approved" : "rejected",
        stageFrom: "pending",
        stageTo: approved ? "approved" : "rejected",
        actorName: byName,
        actorRole: user.isAdmin ? "admin" : "manager",
        conditionNote: note ?? undefined,
      });
      await createNotification({
        type: approved ? "success" : "info",
        title: approved ? "อนุมัติเอกสารแล้ว" : "ปฏิเสธเอกสาร",
        message: log.source_doc_index ?? "",
        from_dept: "ฝ่ายอนุมัติ",
        to_dept: targetDept,
      });
    } else if (log.workflow_type === "Finance_Approval") {
      const byName = user.full_name ?? user.email;
      if (log.source_record_id) {
        await supabase.from("approvals")
          .update({ status: approved ? "approved" : "rejected", approved_by: byName, approved_at: new Date().toISOString() })
          .eq("id", log.source_record_id);

        // If second-level approval (admin), also approve first-level logs
        if (user.isAdmin && log.amount && log.amount >= 500000) {
          await supabase.from("approval_logs")
            .update({ action_taken: "Approved", action_timestamp: new Date().toISOString(), approver_email: user.email })
            .eq("source_record_id", log.source_record_id)
            .eq("workflow_type", "Finance_Approval")
            .eq("action_taken", "Pending");
        }
      }
      if (approved) {
        await logWorkflowEvent({
          workflowType: "Finance_Approval",
          sourceRecordId: log.source_record_id ?? "",
          docIndex: log.source_doc_index,
          eventType: "approved",
          stageFrom: "in_review",
          stageTo: "approved",
          actorName: byName,
          actorRole: user.isAdmin ? "admin" : "finance",
          amount: log.amount ?? null,
        });
      } else {
        await logWorkflowEvent({
          workflowType: "Finance_Approval",
          sourceRecordId: log.source_record_id ?? "",
          docIndex: log.source_doc_index,
          eventType: "rejected",
          stageFrom: "in_review",
          stageTo: "rejected",
          actorName: byName,
          actorRole: user.isAdmin ? "admin" : "finance",
          conditionNote: note ?? undefined,
          amount: log.amount ?? null,
        });
      }
      await createNotification({
        type: approved ? "success" : "info",
        title: approved ? "อนุมัติรายจ่ายแล้ว" : "ปฏิเสธรายจ่าย",
        message: `${log.source_doc_index ?? ""} — ฿${(log.amount ?? 0).toLocaleString("th-TH")}`,
        from_dept: "ฝ่ายอนุมัติ",
        to_dept: targetDept,
      });
    } else if (log.workflow_type === "Leave_Request") {
      const byName = user.full_name ?? user.email;
      if (log.source_record_id) {
        await supabase.from("leave_requests")
          .update({ status: approved ? "approved" : "rejected" })
          .eq("id", log.source_record_id);
        await closeWorkQueue(log.source_record_id, "manager", byName);
      }
      await logWorkflowEvent({
        workflowType: "Leave_Request",
        sourceRecordId: log.source_record_id ?? "",
        docIndex: log.source_doc_index,
        eventType: approved ? "approved" : "rejected",
        stageFrom: "pending",
        stageTo: approved ? "approved" : "rejected",
        actorName: byName,
        actorRole: user.isAdmin ? "admin" : "manager",
        conditionNote: note ?? undefined,
      });
      await createNotification({
        type: approved ? "success" : "info",
        title: approved ? "อนุมัติการลาแล้ว" : "ปฏิเสธการลา",
        message: log.source_doc_index ?? "",
        from_dept: "ฝ่ายอนุมัติ",
        to_dept: targetDept,
      });
    } else if (log.workflow_type === "Booking_Deposit") {
      const byName = user.full_name ?? user.email;
      // ปฏิเสธเงินจอง → คืนสถานะลูกค้าเป็น New Lead + ปล่อยแปลงกลับเป็นว่าง
      if (!approved && log.source_record_id) {
        const { data: lead } = await supabase.from("leads").select("plot_number").eq("id", log.source_record_id).maybeSingle();
        await supabase.from("leads").update({ status: "New Lead" }).eq("id", log.source_record_id);
        const plot = (lead as { plot_number?: number } | null)?.plot_number;
        if (plot) await supabase.from("houses").update({
          status: "available", sale_status_at: thaiDateStr(), sale_status_by: byName,
          sale_status_note: "ปฏิเสธเงินจอง — คืนแปลงเป็นว่าง",
        }).eq("project_id", PROJECT_ID).eq("plot_number", plot);
      }
      if (log.source_record_id) {
        await closeWorkQueue(log.source_record_id, "manager", byName);
      }
      // อนุมัติแล้ว + ฝ่ายขายรับเงินจองแล้ว → สร้างตารางผ่อนให้ทันที (ขั้นที่ 5 ของงานรับจอง)
      // ไม่ต้องรอให้ใครกดปุ่ม — เดิมลูกค้า 14 รายที่จอง/ขายแล้ว มีตารางผ่อนแค่ 1 ราย
      if (approved && log.source_record_id) {
        const { data: lead } = await supabase.from("leads")
          .select("id, contract_price, budget, booking_deposit, deposit_received_at").eq("id", log.source_record_id).maybeSingle();
        const l = lead as { contract_price?: number | null; budget?: number | null; booking_deposit?: number | null; deposit_received_at?: string | null } | null;
        if (l?.deposit_received_at) {
          const { count } = await supabase.from("customer_installments")
            .select("id", { count: "exact", head: true }).eq("lead_id", log.source_record_id);
          const price = Number(l.contract_price ?? l.budget ?? 0);
          if ((count ?? 0) === 0 && price > 0) {
            const rows = defaultInstallments(price, l.booking_deposit)
              .map(r => ({ ...r, lead_id: log.source_record_id, house_id: null, status: "pending" as const }));
            await supabase.from("customer_installments").insert(rows);
          }
        }
      }
      await logWorkflowEvent({
        workflowType: "Booking_Deposit",
        sourceRecordId: log.source_record_id ?? "",
        docIndex: log.source_doc_index,
        eventType: approved ? "approved" : "rejected",
        stageFrom: "pending",
        stageTo: approved ? "approved" : "rejected",
        actorName: byName,
        actorRole: user.isAdmin ? "admin" : "manager",
        conditionNote: note ?? undefined,
        amount: log.amount ?? null,
      });
      await createNotification({
        type: approved ? "success" : "info",
        title: approved ? "อนุมัติเงินจองแล้ว" : "ปฏิเสธเงินจอง — คืนสถานะลูกค้า",
        message: log.source_doc_index ?? "",
        from_dept: "ฝ่ายอนุมัติ",
        to_dept: "ฝ่ายขาย",
      });
    } else if (log.workflow_type === "Contract_Approval") {
      const byName = user.full_name ?? user.email;
      if (approved && log.source_record_id) {
        // Group C: อนุมัติแล้วจึง "ปิดการขายจริง" — รับรู้รายได้ + บ้าน sold + lead=Closed Deal
        const fin = await finalizeSale(log.source_record_id, byName);
        if (!fin.ok) alert(`บันทึกอนุมัติแล้ว แต่ปิดการขายไม่สำเร็จ: ${fin.reason ?? "ไม่ทราบสาเหตุ"} — ตรวจข้อมูลลูกค้าแล้วแจ้งฝ่ายขาย`);
        await closeWorkQueue(log.source_record_id, "sales_ai", byName);
        await logWorkflowEvent({
          workflowType: "Contract_Approval",
          sourceRecordId: log.source_record_id,
          docIndex: log.source_doc_index,
          eventType: "approved",
          stageFrom: "pending",
          stageTo: "approved",
          actorName: byName,
          actorRole: user.isAdmin ? "admin" : "sales_ai",
          amount: fin.amount ?? log.amount ?? null,
        });
        if (fin.ok) broadcastCelebration({ event: "transfer", customerName: fin.customerName, plotNumber: fin.plot, amount: fin.amount, salesPerson: byName, byUserId: user.id });
      } else if (!approved && log.source_record_id) {
        // ปฏิเสธปิดการขาย → คืนสถานะเป็น "อนุมัติสินเชื่อ" (ขั้นก่อนปิด) ไม่รับรู้รายได้
        await supabase.from("leads").update({ status: "Loan Approved" }).eq("id", log.source_record_id);
        await logWorkflowEvent({
          workflowType: "Contract_Approval",
          sourceRecordId: log.source_record_id,
          docIndex: log.source_doc_index,
          eventType: "rejected",
          stageFrom: "pending",
          stageTo: "rejected",
          actorName: byName,
          actorRole: user.isAdmin ? "admin" : "sales_ai",
          conditionNote: note ?? undefined,
          amount: log.amount ?? null,
        });
      }
      await createNotification({
        type: approved ? "success" : "info",
        title: approved ? "อนุมัติปิดการขายแล้ว — รับรู้รายได้" : "ปฏิเสธปิดการขาย — คืนสถานะ",
        message: log.source_doc_index ?? "",
        from_dept: "ฝ่ายอนุมัติ",
        to_dept: "ฝ่ายขาย",
      });
    } else if (log.workflow_type === "Marketing_Budget") {
      const byName = user.full_name ?? user.email;
      if (log.source_record_id) {
        await supabase.from("marketing_budgets")
          .update({ status: approved ? "approved" : "rejected" })
          .eq("id", log.source_record_id);
        await closeWorkQueue(log.source_record_id, "manager", byName);
      }
      await logWorkflowEvent({
        workflowType: "Marketing_Budget",
        sourceRecordId: log.source_record_id ?? "",
        docIndex: log.source_doc_index,
        eventType: approved ? "approved" : "rejected",
        stageFrom: "pending",
        stageTo: approved ? "approved" : "rejected",
        actorName: byName,
        actorRole: user.isAdmin ? "admin" : "manager",
        conditionNote: note ?? undefined,
        amount: log.amount ?? null,
      });
      await createNotification({
        type: approved ? "success" : "info",
        title: approved ? "อนุมัติงบการตลาดแล้ว" : "ปฏิเสธงบการตลาด",
        message: log.source_doc_index ?? "",
        from_dept: "ฝ่ายอนุมัติ",
        to_dept: "ฝ่ายการตลาด",
      });
    } else if (log.workflow_type === "Purchase_Request") {
      const byName = user.full_name ?? user.email;
      if (log.source_record_id) {
        await supabase.from("purchase_requests")
          .update({
            status: approved ? "approved" : "rejected",
            approver: byName,
            approved_at: approved ? new Date().toISOString() : null,
            reject_reason: approved ? null : (note ?? null)
          })
          .eq("id", log.source_record_id);
        await closeWorkQueue(log.source_record_id, "manager", byName);
        if (approved) {
          await createWorkQueue({
            workflowType: "Purchase_Request",
            sourceRecordId: log.source_record_id,
            docIndex: log.source_doc_index,
            title: `บันทึกจ่าย: ${log.source_doc_index ?? ""}`,
            amount: log.amount ?? null,
            assignedRole: "finance",
            slaDueAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
          });
        }
      }
      await logWorkflowEvent({
        workflowType: "Purchase_Request",
        sourceRecordId: log.source_record_id ?? "",
        docIndex: log.source_doc_index,
        eventType: approved ? "approved" : "rejected",
        stageFrom: "pending",
        stageTo: approved ? "approved" : "rejected",
        actorName: byName,
        actorRole: user.isAdmin ? "admin" : "manager",
        conditionNote: note ?? undefined,
        amount: log.amount ?? null,
      });
      await createNotification({
        type: approved ? "success" : "info",
        title: approved ? "อนุมัติเสนอซื้อแล้ว — รอบันทึกจ่าย" : "ปฏิเสธเสนอซื้อ",
        message: `${log.source_doc_index ?? ""}\n${note ?? ""}`,
        from_dept: "ผู้บริหาร",
        to_dept: "ฝ่ายการเงิน",
        record_id: log.source_record_id ?? undefined,
        link: "/office?tab=finance",
      });
    } else if (log.workflow_type === LEAD_MERGE_WORKFLOW) {
      // v8.11: พนักงานขอรวมลูกค้าซ้ำ -> ผู้บริหารอนุมัติ -> ระบบรวมให้ (ใบที่ไม่ใช้ถูกระบุว่าเป็น "ลูกค้าซ้ำ")
      const byName = user.full_name ?? user.email;
      const codes = parseMergeCodes(log.source_doc_index);
      if (approved) {
        const r = await executeMergeRequest(supabase, log, {
          name: byName, role: user.role ?? null, dept: user.department ?? null, dateLabel: thaiDateStr(),
        });
        if (!r.ok) alert(`อนุมัติแล้ว แต่รวมใบไม่สำเร็จ: ${r.reason}\nให้เปิดหน้าลูกค้าแล้วรวมเอง`);
      }
      let requesterEmail: string | null = null;
      if (submitterId) {
        const { data: su } = await supabase.from("users").select("email").eq("id", submitterId).maybeSingle();
        requesterEmail = (su as { email?: string } | null)?.email ?? null;
      }
      await createNotification({
        type: approved ? "success" : "info",
        title: approved
          ? `อนุมัติรวมลูกค้าซ้ำแล้ว — ${codes?.dupCode ?? ""} → ${codes?.primaryCode ?? ""}`
          : `ไม่อนุมัติรวมลูกค้าซ้ำ — ${codes?.dupCode ?? ""}`,
        message: `${log.source_doc_index ?? ""}${note ? `\nหมายเหตุผู้บริหาร: ${note}` : ""}`,
        from_dept: "ผู้บริหาร",
        to_dept: "ฝ่ายขาย",
        to_user_email: requesterEmail,
        record_id: log.source_record_id ?? undefined,
        link: "/crm",
      });
    }

    // ปิดงานในกล่องผู้จัดการ + บันทึก timeline (Installment_Review จัดการเองด้านบนแล้ว — กัน event ซ้ำ)
    if (log.workflow_type !== "Installment_Review") {
      await resolveApprovalQueue({
        workflowType: log.workflow_type,
        sourceRecordId: log.source_record_id ?? log.id,
        docIndex: log.source_doc_index,
        approved,
        amount: log.amount ?? null,
        actorName: user.full_name ?? user.email,
        actorRole: user.isAdmin ? "admin" : "manager",
        conditionNote: approved ? undefined : (note ?? undefined),
      });
    }

    await logAction("approvals", action.toLowerCase(), `${action} — ${log.workflow_type}: ${log.source_doc_index ?? ""}`, log.id);
    setProcessingId(null);
    setDetail(null);
    fetchLogs();    return true;
  };

  return (
    <div className="px-4 py-5 max-w-lg mx-auto space-y-5">
      {/* v8.12: คำขอแก้ไขข้อมูลลูกค้า — อนุมัติสิทธิ์/ตรวจผลการแก้ (แสดงเฉพาะผู้บริหารเมื่อมีรายการ) */}
      <LeadEditReviewPanel />
      {/* Summary */}
      <div className="grid grid-cols-3 gap-3">
        <GlassCard gold className="p-3 text-center">
          <BadgeCheck size={16} className="text-aviva-gold mx-auto mb-1" />
          <p className="text-xl font-bold text-aviva-gold">{pendingCount}</p>
          <p className="text-[10px] text-aviva-secondary">รออนุมัติ</p>
        </GlassCard>
        <GlassCard className="p-3 text-center">
          <CheckCircle size={16} className="text-green-400 mx-auto mb-1" />
          <p className="text-xl font-bold text-green-400">{logs.filter(l => normAction(l.action_taken) === "Approved").length}</p>
          <p className="text-[10px] text-aviva-secondary">อนุมัติแล้ว</p>
        </GlassCard>
        <GlassCard className="p-3 text-center">
          <XCircle size={16} className="text-red-400 mx-auto mb-1" />
          <p className="text-xl font-bold text-red-400">{logs.filter(l => normAction(l.action_taken) === "Rejected").length}</p>
          <p className="text-[10px] text-aviva-secondary">ปฏิเสธ</p>
        </GlassCard>
      </div>

      {/* SLA warning */}
      {logs.filter(l => normAction(l.action_taken) === "Pending" && slaDaysLeft(l.sla_due_at) !== null && (slaDaysLeft(l.sla_due_at) as number) <= 1).length > 0 && (
        <GlassCard className="p-3 border border-red-500/30 bg-red-500/5">
          <div className="flex items-center gap-2">
            <AlertTriangle size={14} className="text-red-400 flex-shrink-0" />
            <span className="text-xs text-red-400">
              <b>{logs.filter(l => normAction(l.action_taken) === "Pending" && slaDaysLeft(l.sla_due_at) !== null && (slaDaysLeft(l.sla_due_at) as number) <= 1).length} รายการ</b> SLA ใกล้ครบ/เกินกำหนด — ดำเนินการด่วน
            </span>
          </div>
        </GlassCard>
      )}

      {/* Filters */}
      <div className="space-y-2">
        <div className="relative">
          <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-aviva-secondary" />
          <input type="text" placeholder="ค้นหารายการ..."
            value={search} onChange={e => setSearch(e.target.value)}
            className="w-full bg-aviva-card border border-aviva-gold/10 rounded-xl pl-8 pr-4 py-2 text-xs text-aviva-text placeholder:text-aviva-secondary/50 outline-none focus:border-aviva-gold/40" />
        </div>
        <div className="flex gap-1.5 flex-wrap">
          {(["all", ...Object.keys(WORKFLOW_CONFIG)] as const).map(k => (
            <button key={k} onClick={() => setFilterType(k)}
              className={clsx(
                "px-2.5 py-1 rounded-lg text-[10px] font-medium border transition-all",
                filterType === k ? "bg-aviva-gold text-aviva-bg border-aviva-gold" : "bg-aviva-card text-aviva-secondary border-aviva-gold/10"
              )}>
              {k === "all" ? "ทุกประเภท" : WORKFLOW_CONFIG[k]?.label}
            </button>
          ))}
        </div>
        <div className="flex gap-1.5">
          {(["all", "Pending", "Approved", "Rejected"] as const).map(k => (
            <button key={k} onClick={() => setFilterAction(k)}
              className={clsx(
                "flex-1 py-1.5 rounded-xl text-[10px] font-medium border transition-all",
                filterAction === k ? "bg-aviva-gold text-aviva-bg border-aviva-gold" : "bg-aviva-card text-aviva-secondary border-aviva-gold/10"
              )}>
              {k === "all" ? "ทุกสถานะ" : ACTION_CONFIG[k]?.label}
            </button>
          ))}
        </div>
      </div>

      {/* List */}
      <div className="space-y-2">
        <SectionHeader title={`รายการ (${filtered.length})`} subtitle={
          Object.entries(SLA_DAYS).map(([wf, d]) => `${WORKFLOW_LABELS[wf] ?? wf}: ${d}d`).join(" · ")
        } />
        {loading ? (
          [1, 2, 3].map(i => <div key={i} className="h-16 rounded-xl bg-aviva-card/50 animate-pulse" />)
        ) : filtered.length === 0 ? (
          <GlassCard className="p-8 text-center">
            <BadgeCheck size={28} className="text-aviva-secondary/30 mx-auto mb-2" />
            <p className="text-aviva-secondary text-sm">ไม่มีรายการที่ตรงกับเงื่อนไข</p>
          </GlassCard>
        ) : (
          filtered.map(log => {
            const cfg = WORKFLOW_CONFIG[log.workflow_type] ?? { label: log.workflow_type, icon: FileText, color: "text-aviva-secondary", bg: "bg-aviva-bg/50", border: "border-aviva-gold/10" };
            const actionCfg = ACTION_CONFIG[normAction(log.action_taken)] ?? ACTION_CONFIG.Pending;
            const Icon = cfg.icon;
            const isExpanded = expandedId === log.id;
            const isPending = normAction(log.action_taken) === "Pending";
            const canAct = isPending && (log.workflow_type === PAYMENT_RECEIPT_WORKFLOW ? isPaymentChecker(user?.role) : (user?.isManager || user?.isAdmin));

            return (
              <GlassCard key={log.id} dataFocus={log.source_record_id ?? log.id} className={clsx("p-3 border", cfg.border)}>
                {/* แตะที่การ์ดเพื่อดูรายละเอียดคำขอฉบับเต็ม + ประวัติการส่งต่องาน
                    (Pom ถาม 9 ต.ค. 69: "เข้าไปดูรายละเอียดแต่ละรายการได้ไหม" — เดิมเปิดไม่ได้เลย
                     โมดัลเขียนไว้ครบแต่ไม่มีจุดไหนเรียก setDetail จึงเป็นโค้ดที่ไม่เคยถูกใช้) */}
                <div className="flex items-start gap-2.5 cursor-pointer" role="button" tabIndex={0}
                  onClick={() => setDetail(log)}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setDetail(log); } }}>
                  <div className={clsx("w-8 h-8 rounded-xl flex items-center justify-center flex-shrink-0", cfg.bg)}>
                    <Icon size={14} className={cfg.color} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap mb-0.5">
                      <span className={clsx("text-[9px] font-bold px-1.5 py-0.5 rounded-full", cfg.bg, cfg.color)}>{cfg.label}</span>
                      <span className={clsx("text-[9px] font-bold px-1.5 py-0.5 rounded-full", actionCfg.bg, actionCfg.color)}>{actionCfg.label}</span>
                      <SlaChip sla_due_at={log.sla_due_at} action={normAction(log.action_taken)} />
                      {log.escalated_at && (
                        <span className="text-[9px] text-red-400 bg-red-500/10 px-1.5 py-0.5 rounded-full border border-red-500/20 font-semibold">
                          🚨 Escalated {log.escalation_count ? `(${log.escalation_count})` : ""}
                        </span>
                      )}
                      {log.amount !== null && (
                        <span className="text-[9px] text-aviva-gold bg-aviva-gold/10 px-1.5 py-0.5 rounded-full border border-aviva-gold/20">
                          ฿{(log.amount).toLocaleString("th-TH")}
                        </span>
                      )}
                    </div>
                    <ApprovalRouteBar log={log} />
                    <p className="text-[10px] text-aviva-secondary mt-1">
                      {new Date(log.created_at).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" })}
                    </p>
                  </div>
                  <div className="flex items-center gap-1 flex-shrink-0">
                    {canAct && (
                      <button onClick={(e) => { e.stopPropagation(); setVerifyLog(log); }}
                        className="text-[10px] px-2 py-1 rounded-lg bg-aviva-gold/20 text-aviva-gold border border-aviva-gold/30">
                        ตรวจสอบ &amp; อนุมัติ
                      </button>
                    )}
                    <button aria-label={isExpanded ? "ย่อข้อมูลย่อ" : "ดูข้อมูลย่อ"}
                      onClick={(e) => { e.stopPropagation(); setExpandedId(isExpanded ? null : log.id); }}
                      className="text-aviva-secondary">
                      {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div className="mt-3 pt-3 border-t border-aviva-gold/10 space-y-1.5 text-[11px]">
                    <div className="flex justify-between">
                      <span className="text-aviva-secondary">ประเภท</span>
                      <span className="text-aviva-text">{WORKFLOW_LABELS[log.workflow_type] ?? log.workflow_type}</span>
                    </div>
                    {log.current_approver_role && (
                      <div className="flex justify-between">
                        <span className="text-aviva-secondary">ผู้อนุมัติ</span>
                        <span className="text-aviva-text capitalize">{log.current_approver_role}</span>
                      </div>
                    )}
                    {log.approver_email && (
                      <div className="flex justify-between">
                        <span className="text-aviva-secondary">อนุมัติโดย</span>
                        <span className="text-aviva-text">{log.approver_email}</span>
                      </div>
                    )}
                    {log.action_timestamp && (
                      <div className="flex justify-between">
                        <span className="text-aviva-secondary">วันดำเนินการ</span>
                        <span className="text-aviva-text">{new Date(log.action_timestamp).toLocaleString("th-TH", { dateStyle: "short", timeStyle: "short" })}</span>
                      </div>
                    )}
                    {log.sla_due_at && (
                      <div className="flex justify-between">
                        <span className="text-aviva-secondary">SLA ครบกำหนด</span>
                        <span className="text-aviva-text">{new Date(log.sla_due_at).toLocaleDateString("th-TH", { dateStyle: "short" })}</span>
                      </div>
                    )}
                    {log.escalated_at && (
                      <div className="flex justify-between">
                        <span className="text-aviva-secondary">Escalated At</span>
                        <span className="text-red-400 font-semibold">{new Date(log.escalated_at).toLocaleString("th-TH", { dateStyle: "short", timeStyle: "short" })}</span>
                      </div>
                    )}
                    {log.escalation_count !== undefined && log.escalation_count > 0 && (
                      <div className="flex justify-between">
                        <span className="text-aviva-secondary">Escalation Count</span>
                        <span className="text-red-400 font-semibold">{log.escalation_count}x</span>
                      </div>
                    )}
                    {log.escalated_to_role && (
                      <div className="flex justify-between">
                        <span className="text-aviva-secondary">Escalated To</span>
                        <span className="text-aviva-text capitalize">{log.escalated_to_role}</span>
                      </div>
                    )}
                    {log.notes && (
                      <div className="flex justify-between">
                        <span className="text-aviva-secondary">หมายเหตุ</span>
                        <span className="text-aviva-text text-right max-w-[60%]">{log.notes}</span>
                      </div>
                    )}
                  </div>
                )}
              </GlassCard>
            );
          })
        )}
        {hasMore && !loading && (
          <button onClick={loadMore} disabled={loadingMore}
            className="w-full py-3 text-xs text-aviva-secondary border border-aviva-gold/10 rounded-xl bg-aviva-card/50 hover:border-aviva-gold/30 disabled:opacity-50">
            {loadingMore ? "กำลังโหลด..." : "โหลดเพิ่มเติม"}
          </button>
        )}
      </div>

      {/* Detail / Action Modal */}
      {detail && (() => {
        // เรื่องที่ตัดสินไปแล้วเปิดดูได้ แต่กดอนุมัติ/ปฏิเสธซ้ำไม่ได้
        const decided = normAction(detail.action_taken) !== "Pending";
        const canActNow = !decided && (detail.workflow_type === PAYMENT_RECEIPT_WORKFLOW ? isPaymentChecker(user?.role) : (user?.isManager || user?.isAdmin));
        const outcome = ACTION_CONFIG[normAction(detail.action_taken)] ?? ACTION_CONFIG.Pending;
        return (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm" role="presentation">
          <div className="w-full max-w-lg bg-aviva-card rounded-t-3xl p-6 pb-10 space-y-4 mb-14 max-h-[88vh] overflow-y-auto" role="dialog" aria-labelledby="approval-modal-title" aria-modal="true">
            <div className="flex items-center justify-between">
              <h2 id="approval-modal-title" className="text-base font-bold text-aviva-text">
                {canActNow ? "ดำเนินการอนุมัติ" : "รายละเอียดคำขอ"}
              </h2>
              <button aria-label="ปิด" onClick={() => setDetail(null)}><X size={20} className="text-aviva-secondary" /></button>
            </div>
            <div className="bg-aviva-bg rounded-xl p-4 space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-aviva-secondary">ประเภท</span>
                <span className="text-aviva-text font-medium">{WORKFLOW_LABELS[detail.workflow_type] ?? detail.workflow_type}</span>
              </div>
              {detail.amount !== null && (
                <div className="flex justify-between">
                  <span className="text-aviva-secondary">ยอดเงิน</span>
                  <span className="text-aviva-gold font-bold">฿{detail.amount.toLocaleString("th-TH")}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-aviva-secondary">รายละเอียด</span>
                <span className="text-aviva-text text-right max-w-[60%] text-xs">{detail.source_doc_index ?? "-"}</span>
              </div>
              {detail.sla_due_at && (
                <div className="flex justify-between">
                  <span className="text-aviva-secondary">SLA</span>
                  <SlaChip sla_due_at={detail.sla_due_at} action={normAction(detail.action_taken)} />
                </div>
              )}
            </div>
            {decided && (
              <div className="bg-aviva-bg rounded-xl p-4 space-y-2 text-sm">
                <p className="text-xs font-semibold text-aviva-secondary/70 mb-1">ผลการพิจารณา</p>
                <div className="flex justify-between">
                  <span className="text-aviva-secondary">ผล</span>
                  <span className={clsx("font-bold", outcome.color)}>{outcome.label}</span>
                </div>
                {detail.approver_email && (
                  <div className="flex justify-between">
                    <span className="text-aviva-secondary">ผู้พิจารณา</span>
                    <span className="text-aviva-text text-right max-w-[60%] break-all">{detail.approver_email}</span>
                  </div>
                )}
                {detail.action_timestamp && (
                  <div className="flex justify-between">
                    <span className="text-aviva-secondary">เมื่อ</span>
                    <span className="text-aviva-text">{new Date(detail.action_timestamp).toLocaleString("th-TH", { dateStyle: "medium", timeStyle: "short" })}</span>
                  </div>
                )}
                {detail.notes && (
                  <div className="flex justify-between">
                    <span className="text-aviva-secondary">หมายเหตุ</span>
                    <span className="text-aviva-text text-right max-w-[60%]">{detail.notes}</span>
                  </div>
                )}
              </div>
            )}
            <SourceDetail log={detail} />
            {detail.source_record_id && (
              <div className="border-t border-aviva-gold/10 pt-3">
                <p className="text-xs font-semibold text-aviva-secondary/70 mb-2">ประวัติการส่งต่องาน</p>
                <WorkflowTimeline sourceRecordId={detail.source_record_id} />
              </div>
            )}
            {canActNow && (
            <div>
              <label className="text-xs text-aviva-secondary mb-1 block">หมายเหตุ (ถ้ามี)</label>
              <textarea
                value={notes[detail.id] ?? ""}
                onChange={e => setNotes(prev => ({ ...prev, [detail.id]: e.target.value }))}
                rows={2}
                placeholder="เหตุผลการอนุมัติ/ปฏิเสธ..."
                className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text outline-none focus:border-aviva-gold/60 resize-none placeholder:text-aviva-secondary/40"
              />
            </div>
            )}
            {!canActNow && (
              <p className="text-[11px] text-aviva-secondary bg-aviva-bg/60 rounded-xl px-3 py-2.5">
                {decided
                  ? "เรื่องนี้พิจารณาเสร็จแล้ว เปิดดูได้อย่างเดียว ไม่สามารถเปลี่ยนผลย้อนหลังได้"
                  : "เรื่องนี้ยังรอพิจารณา — เฉพาะผู้จัดการ/ผู้บริหารเท่านั้นที่กดอนุมัติหรือปฏิเสธได้"}
              </p>
            )}
            {canActNow && (
            <div className="flex gap-3">
              <button
                onClick={() => handleApprove(detail, true)}
                disabled={processingId === detail.id}
                className="flex-1 py-3.5 bg-green-500/20 text-green-400 border border-green-500/30 rounded-2xl text-sm font-bold disabled:opacity-50 flex items-center justify-center gap-2">
                <CheckCircle size={16} /> อนุมัติ
              </button>
              <button
                onClick={() => handleApprove(detail, false)}
                disabled={processingId === detail.id}
                className="flex-1 py-3.5 bg-red-500/20 text-red-400 border border-red-500/30 rounded-2xl text-sm font-bold disabled:opacity-50 flex items-center justify-center gap-2">
                <XCircle size={16} /> ปฏิเสธ
              </button>
            </div>
            )}
          </div>
        </div>
        );
      })()}

      {verifyLog && (
        <ApprovalVerifyModal
          log={verifyLog as VerifyLog}
          logId={verifyLog.id}
          attachedBy={user?.full_name ?? user?.email ?? "ผู้ใช้"}
          busy={processingId === verifyLog.id}
          onClose={() => setVerifyLog(null)}
          onApprove={async (items) => {
            const l = verifyLog; setVerifyLog(null);
            if (!(await handleApprove(l, true))) return;
            const s = summarizeApproval(l);
            await logAction("approvals", "verify_approve",
              `ตรวจสอบ & อนุมัติ — ${s.subject} (จาก ${s.fromName})${l.amount ? ` ฿${Number(l.amount).toLocaleString("th-TH")}` : ""} · ยืนยัน: ${items.join(", ")}`,
              l.source_record_id ?? undefined, { department: user?.department });
          }}
          onReject={async (c) => {
            const l = verifyLog; setVerifyLog(null);
            if (!(await handleApprove(l, false, c))) return;
            const s = summarizeApproval(l);
            await logAction("approvals", "verify_reject",
              `ตรวจสอบ & ปฏิเสธ — ${s.subject} (จาก ${s.fromName}) · เหตุผล: ${c}`,
              l.source_record_id ?? undefined, { department: user?.department });
          }}
        />
      )}
    </div>
  );
}

// ─── Registry (Customer Installment Viewer) ──────────────────────────────────────────────

function RegistryContent() {
  const [leads, setLeads] = useState<{ id: string; customer_name: string; house_slot?: { house_number: string } | null }[]>([]);
  const [selectedLead, setSelectedLead] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    supabase.from("leads")
      .select("id, customer_name, house_slot:houses(house_number)")
      .eq("project_id", PROJECT_ID)
      .is("duplicate_of", null)
      .order("customer_name").limit(2000)
      .then(({ data }) => {
        setLeads((data as unknown as typeof leads) ?? []);
        setLoading(false);
      });
  }, []);

  const filtered = leads.filter(l =>
    l.customer_name.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="px-4 py-5 max-w-lg mx-auto space-y-4">
      <SectionHeader title="ทะเบียนงวดชำระ" subtitle="การชำระเงินงวดของลูกค้าแต่ละราย" />
      <div className="relative">
        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-aviva-secondary" />
        <input type="text" placeholder="ค้นหาชื่อลูกค้า..."
          value={search} onChange={e => setSearch(e.target.value)}
          className="w-full bg-aviva-card border border-aviva-gold/10 rounded-xl pl-8 pr-4 py-2.5 text-sm text-aviva-text placeholder:text-aviva-secondary/50 outline-none focus:border-aviva-gold/40" />
      </div>
      {loading ? (
        [1, 2, 3].map(i => <div key={i} className="h-14 rounded-xl bg-aviva-card/50 animate-pulse" />)
      ) : filtered.length === 0 ? (
        <GlassCard className="p-8 text-center"><p className="text-aviva-secondary text-sm">ไม่พบลูกค้า</p></GlassCard>
      ) : (
        filtered.map(lead => (
          <GlassCard key={lead.id} className="p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-semibold text-aviva-text">{lead.customer_name}</p>
                {lead.house_slot?.house_number && (
                  <p className="text-xs text-aviva-secondary mt-0.5">ยูนิต: {lead.house_slot.house_number}</p>
                )}
              </div>
              <button
                onClick={() => setSelectedLead(selectedLead === lead.id ? null : lead.id)}
                className="text-[11px] text-aviva-gold border border-aviva-gold/30 px-2.5 py-1 rounded-lg">
                {selectedLead === lead.id ? "ปิด" : "ดูงวด"}
              </button>
            </div>
            {selectedLead === lead.id && <InstallmentViewer leadId={lead.id} />}
          </GlassCard>
        ))
      )}
    </div>
  );
}

function InstallmentViewer({ leadId }: { leadId: string }) {
  const [installments, setInstallments] = useState<CustomerInstallment[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    supabase.from("customer_installments")
      .select("*")
      .eq("lead_id", leadId)
      .order("installment_no").limit(300)
      .then(({ data }) => {
        setInstallments((data as CustomerInstallment[]) ?? []);
        setLoading(false);
      });
  }, [leadId]);

  if (loading) return <div className="mt-3 h-12 rounded-xl bg-aviva-bg/50 animate-pulse" />;
  if (installments.length === 0) return (
    <div className="mt-3 text-center py-4">
      <p className="text-xs text-aviva-secondary">ยังไม่มีงวดชำระ</p>
    </div>
  );

  const paid = installments.filter(i => i.status === "paid").length;
  const total = installments.length;
  const totalAmt = installments.reduce((s, i) => s + Number(i.amount), 0);
  const paidAmt = installments.filter(i => i.status === "paid").reduce((s, i) => s + Number(i.amount), 0);

  return (
    <div className="mt-3 space-y-2">
      <div className="flex justify-between text-xs text-aviva-secondary">
        <span>ชำระแล้ว {paid}/{total} งวด</span>
        <span>฿{paidAmt.toLocaleString("th-TH")} / ฿{totalAmt.toLocaleString("th-TH")}</span>
      </div>
      <div className="h-1.5 bg-aviva-bg rounded-full overflow-hidden">
        <div className="h-full bg-aviva-gold rounded-full transition-all" style={{ width: `${total > 0 ? Math.round((paid / total) * 100) : 0}%` }} />
      </div>
      <div className="space-y-1.5">
        {installments.map(inst => (
          <div key={inst.id} className={clsx(
            "flex items-center justify-between px-3 py-2 rounded-xl text-xs",
            inst.status === "paid" ? "bg-green-500/10 border border-green-500/15" : "bg-aviva-bg/50"
          )}>
            <div>
              <p className="font-medium text-aviva-text">งวดที่ {inst.installment_no} — {inst.name}</p>
              {inst.due_date && <p className="text-[10px] text-aviva-secondary">ครบกำหนด: {inst.due_date}</p>}
            </div>
            <div className="text-right">
              <p className="font-bold text-aviva-gold">฿{Number(inst.amount).toLocaleString("th-TH")}</p>
              <span className={clsx("text-[9px] px-1.5 py-0.5 rounded-full",
                inst.status === "paid" ? "bg-green-500/20 text-green-400" :
                inst.status === "overdue" ? "bg-red-500/20 text-red-400" :
                "bg-yellow-500/20 text-yellow-400"
              )}>
                {inst.status === "paid" ? "ชำระแล้ว" : inst.status === "overdue" ? "เกินกำหนด" : "รอชำระ"}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Main Page ─────────────────────────────────────────────────────────────────────────

export default function ApprovalsPage() {
  const [mainTab, setMainTab] = useState<MainTab>("approvals");

  return (
    <div className="min-h-screen bg-aviva-bg pb-24">
      <div className="sticky top-0 z-40 bg-aviva-bg/95 backdrop-blur-sm border-b border-aviva-gold/10 px-4 pt-12 pb-3">
        <div className="max-w-lg mx-auto">
          <div className="flex items-center gap-3 mb-3">
            <Link href="/dashboard" className="text-aviva-secondary">
              <Home size={18} />
            </Link>
            <h1 className="text-lg font-bold text-aviva-text">ระบบอนุมัติ</h1>
          </div>
          <div className="flex gap-2">
            {(["approvals", "registry"] as const).map(tab => (
              <button key={tab} onClick={() => setMainTab(tab)}
                className={clsx(
                  "flex-1 py-2 rounded-xl text-xs font-semibold border transition-all",
                  mainTab === tab
                    ? "bg-aviva-gold text-aviva-bg border-aviva-gold"
                    : "bg-aviva-card text-aviva-secondary border-aviva-gold/10"
                )}>
                {tab === "approvals" ? "คำขออนุมัติ" : "ทะเบียนงวดชำระ"}
              </button>
            ))}
          </div>
        </div>
      </div>
      {mainTab === "approvals" && <ApprovalsContent />}
      {mainTab === "registry" && <RegistryContent />}
    </div>
  );
}

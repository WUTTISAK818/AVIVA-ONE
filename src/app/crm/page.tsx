"use client";

import { useState, useEffect, useMemo, useRef } from "react";
import Link from "next/link";
import { Search, Star, Phone, Plus, X, Pencil, MessageCircle, PhoneCall, TrendingUp, Download, Bot, Send, MapPin, Printer, FileText, Camera, Loader2 } from "lucide-react";
import clsx from "clsx";
import SectionHeader from "@/components/SectionHeader";
import GlassCard from "@/components/GlassCard";
import AIInsightPanel from "@/components/AIInsightPanel";
import DeptBriefingPanel from "@/components/DeptBriefingPanel";
import DeptAIChat from "@/components/DeptAIChat";
import PeriodFilter, { type Period } from "@/components/PeriodFilter";
import Toast, { type ToastType } from "@/components/Toast";
import { supabase } from "@/lib/supabase";
import { pipelineStages, CLOSED_LOST_STATUSES, isClosedLost, type LeadStatus } from "@/lib/mock-data";
import { createNotification, notifyActivityLine, notifyMilestone } from "@/lib/notify";
import { alertOthersInterestedInPlot } from "@/lib/plot-interest";
import { useCurrentUser } from "@/lib/user-context";
import WeeklyIntakeWidget from "@/components/WeeklyIntakeWidget";
import FollowupReportCard from "@/components/FollowupReportCard";
import FollowupQueueCard from "@/components/FollowupQueueCard";
import BookingFlowCard from "@/components/BookingFlowCard";
import ChannelConversionCard from "@/components/ChannelConversionCard";
import { BOOKING_FLOW_STATUSES } from "@/lib/booking-flow";
import { generateDocNumber } from "@/lib/doc-numbers";
import { calcSlaDueAt } from "@/lib/approval-matrix";
import AttachDocButton from "@/components/AttachDocButton";
import LoanApplications from "@/components/LoanApplications";
import TransferChecklist from "@/components/TransferChecklist";
import SignedImg from "@/components/SignedImg";
import CelebrationModal from "@/components/CelebrationModal";
import { CONTACT_CHANNELS, isPlaceholderPhone, isUsablePhone, normalizePhoneInput, phoneDisplay, phoneForDocument, NO_PHONE_LABEL } from "@/lib/contact-channel";
import { matchLead, SEARCH_HINT } from "@/lib/lead-search";
import { findDuplicateGroups, findSimilarByName, sortByCompleteness, diffFields, DUP_REASON_LABEL, type DupLead } from "@/lib/lead-duplicates";
import { mergeLeads, buildMergeDocIndex, parseMergeCodes, LEAD_MERGE_WORKFLOW } from "@/lib/lead-merge";
import PlotDetailPanel from "@/components/PlotDetailPanel";
import { broadcastCelebration, type CelebrationPayload } from "@/lib/celebrate";
import { closeWorkQueue, submitApprovalQueue } from "@/lib/workflow-events";
import { uploadPhotos } from "@/lib/upload-photos";
import MultiPhotoInput from "@/components/MultiPhotoInput";
import { PAYMENT_PLAN, DEFAULT_BOOKING_DEPOSIT, bookingDepositOf, defaultInstallments } from "@/lib/payment-plan";
import { PAYMENT_RECEIPT_WORKFLOW } from "@/lib/payment-receipt";
import { checkUploadFile } from "@/lib/upload-photos";
import { compressImage } from "@/lib/image-compress";
import { COMPANY } from "@/lib/company-info";
import ReportSubmitModal, { type AutoReportItem } from "@/components/ReportSubmitModal";
import { buildAutoItems } from "@/lib/report-auto-items";
import { normalizeDateInput, thaiDateOf, thaiDateStr } from "@/lib/thai-date";
import { parseAmount, parseAmountOrZero } from "@/lib/money";
import { recognizeTransferRevenue } from "@/lib/sales-finalize";
import LeadEditRequestCard from "@/components/LeadEditRequestCard";
import { fieldsOf, fieldLabel, groupLabels, isActiveEdit, thaiDateTimeLabel, type LeadEditRequest } from "@/lib/lead-edit-request";
import { processExpiredEditRequests } from "@/lib/lead-edit-notify";
import { thaiDbError } from "@/lib/db-errors";

function escapeHtml(s: string | null | undefined): string {
  // กัน null/undefined: ลูกค้าบางรายไม่มีเบอร์/ข้อมูล — เดิม s.replace ทำหน้าพิมพ์ crash
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const PROJECT_ID = "aaaaaaaa-0000-0000-0000-000000000001";

/** ลูกค้าที่โอนแล้วถูกล็อกไม่ให้พนักงานแก้ไข (กันแก้ยอดขายที่ปิดไปแล้ว)
 *  แต่การขายเก่าหลายรายโอนไปทั้งที่ข้อมูลยังไม่ครบ ผู้บริหารจึงปลดล็อกเป็นรายคนได้
 *  โดยมีวันหมดอายุกำกับ — ถึงวันนั้นล็อกกลับเอง ไม่ต้องมีใครจำไปปิด (Pom เสนอ 23 ต.ค. 69) */
function editUnlocked(lead: { edit_unlocked_until?: string | null }): boolean {
  const until = lead.edit_unlocked_until;
  return !!until && until >= thaiDateStr();
}

/** ร่องรอยการแตะต้องลูกค้าที่โอนแล้ว — ใครปลดล็อก ใครแก้ เมื่อไร
 *  (หลัก Maker-Checker: ปลดล็อกได้ แต่ต้องตรวจย้อนได้ว่าใครทำอะไร) */
async function logTransferredLeadAudit(
  action: "unlock_edit" | "relock_edit" | "edit_after_transfer" | "merge_duplicate" | "unmerge_duplicate" | "status_change_after_transfer" | "edit_via_request",
  description: string,
  leadId: string,
  who: { full_name?: string; email?: string; role?: string; department?: string } | null,
) {
  await supabase.from("audit_log").insert({
    module: "crm",
    action,
    description,
    record_id: leadId,
    performed_by: who?.full_name ?? who?.email ?? null,
    performed_by_role: who?.role ?? null,
    performed_by_dept: who?.department ?? null,
  });
}
/** กองลูกค้าที่ยังไม่มีพนักงานขายดูแล — ไม่ใช่ชื่อคน ห้ามเอาไปจัดอันดับผลงาน */
/** ตัวกรองด่วน — Pom สั่ง 9 พ.ย. 69 ให้ "ค้นหาข้อมูลลูกค้าได้ง่ายที่สุด และมีตัวเลือกมากที่สุด"
 *  คัดจากคำถามที่ฝ่ายขาย/ผู้บริหารถามจริงบ่อย ๆ ไม่ใช่ใส่ให้ครบ ๆ แล้วไม่มีใครใช้ */
type QuickFilter =
  | "none" | "no_phone" | "has_plot" | "no_plot" | "incomplete_sale"
  | "due_followup" | "no_followup" | "visited_no_date";

const QUICK_FILTERS: { value: QuickFilter; label: string }[] = [
  { value: "none",            label: "ทั้งหมด" },
  { value: "due_followup",    label: "ถึงกำหนดติดตาม" },
  { value: "no_followup",     label: "ไม่มีวันนัดติดตาม" },
  { value: "no_phone",        label: "ไม่มีทางติดต่อ" },
  { value: "has_plot",        label: "มีแปลง" },
  { value: "no_plot",         label: "ไม่มีแปลง" },
  { value: "incomplete_sale", label: "ข้อมูลการขายไม่ครบ" },
  { value: "visited_no_date", label: "เยี่ยมชมแต่ไม่มีวันที่" },
];

const SALE_STAGES = new Set(["Booking", "Contract", "Loan Approved", "Closed Deal", "Transfer"]);

function matchQuickFilter(l: {
  phone?: string | null; contact_handle?: string | null; plot_number?: number | null;
  status?: string | null; next_follow_up_date?: string | null; visit_date?: string | null;
  contract_price?: number | null; booking_deposit?: number | null;
  contract_signed_date?: string | null; booking_date?: string | null; transfer_date?: string | null;
}, f: QuickFilter): boolean {
  if (f === "none") return true;
  const today = thaiDateStr();
  switch (f) {
    case "no_phone":
      return !isUsablePhone(l.phone) && !((l.contact_handle ?? "").trim());
    case "has_plot":
      return l.plot_number != null;
    case "no_plot":
      return l.plot_number == null;
    case "due_followup":
      return !!l.next_follow_up_date && l.next_follow_up_date <= today
        && !SALE_STAGES.has(l.status ?? "") && !CLOSED_LOST_STATUSES.includes((l.status ?? "") as LeadStatus);
    case "no_followup":
      return !l.next_follow_up_date
        && !SALE_STAGES.has(l.status ?? "") && !CLOSED_LOST_STATUSES.includes((l.status ?? "") as LeadStatus);
    case "visited_no_date":
      return !l.visit_date && (l.status === "Visit" || SALE_STAGES.has(l.status ?? ""));
    case "incomplete_sale":
      if (!SALE_STAGES.has(l.status ?? "")) return false;
      return l.contract_price == null || Number(l.contract_price) === 0
        || l.booking_deposit == null || !l.contract_signed_date
        || (l.status === "Closed Deal" && (!l.booking_date || !l.transfer_date));
    default:
      return true;
  }
}

const UNOWNED_LABEL = "ยังไม่มีเจ้าของ";
const BOOKING_STATUSES: LeadStatus[] = ["Booking", "Contract", "Loan Approved", "Closed Deal"];
// "Transfer" ถูกรวมเป็น "โอนแล้ว" เดียวกับ "Closed Deal" จึงซ่อนออกจากตัวเลือกใน CRM
// ต่อท้ายด้วยปลายทางแบบ "ไม่ไปต่อ" เพื่อให้ทั้ง dropdown และแถบกรองเห็นพร้อมกัน
const crmStages = [...pipelineStages.filter(s => s !== "Transfer"), ...CLOSED_LOST_STATUSES];
const PLOT_COUNT = 31;

function numberToThai(n: number): string {
  if (n === 0) return "ศูนย์บาทถ้วน";
  const u = ["", "หนึ่ง", "สอง", "สาม", "สี่", "ห้า", "หก", "เจ็ด", "แปด", "เก้า"];
  const p = ["", "สิบ", "ร้อย", "พัน", "หมื่น", "แสน", "ล้าน"];
  const parts: number[] = [];
  let m = Math.round(n);
  while (m > 0) { parts.push(m % 10); m = Math.floor(m / 10); }
  let s = "";
  for (let i = parts.length - 1; i >= 0; i--) {
    if (parts[i] !== 0) s += u[parts[i]] + p[i];
  }
  return s + "บาทถ้วน";
}

interface Lead {
  id: string;
  lead_code?: string;
  customer_name: string;
  phone: string;
  email?: string | null;
  contact_channel?: string | null;
  contact_handle?: string | null;
  budget: number;
  status: LeadStatus;
  source: string;
  ai_score: number;
  notes: string;
  created_at?: string | null;
  created_at_default: string;
  assigned_to?: string | null;
  plot_number?: number | null;
  next_follow_up_date?: string | null;
  last_contact_date?: string | null;
  financing_type?: string | null;
  urgency?: string | null;
  delivery_date?: string | null;
  contract_price?: number | null;
  booking_deposit?: number | null;
  contract_signed_date?: string | null;
  loan_approved_date?: string | null;
  portal_token?: string | null;
  edit_unlocked_until?: string | null;
  edit_unlock_by?: string | null;
  edit_unlock_note?: string | null;
  contact_address?: string | null;
  marital_status?: string | null;
  age_range?: string | null;
  occupation?: string | null;
  current_residence?: string | null;
  product_interest?: string | null;
  room_requirement?: string | null;
  visit_reason?: string | null;
  competitor_projects?: string | null;
  budget_range?: string | null;
  monthly_payment_range?: string | null;
  probability?: string | null;
  addr_detail?: string | null;
  addr_province?: string | null;
  addr_amphoe?: string | null;
  addr_tambon?: string | null;
  addr_zipcode?: string | null;
  booking_date?: string | null;
  transfer_date?: string | null;
  transfer_appointment_date?: string | null;
  booking_by?: string | null;
  transfer_by?: string | null;
  visit_date?: string | null;
  visit_time?: string | null;
  reported_by?: string | null;
  reported_at?: string | null;
  duplicate_of?: string | null;
  merged_at?: string | null;
  merged_by?: string | null;
  merge_note?: string | null;
}

interface CustomerInstallment {
  id: string;
  lead_id: string;
  installment_no: number;
  name: string;
  amount: number;
  due_date: string | null;
  paid_date: string | null;
  status: 'pending' | 'pending_verify' | 'paid' | 'overdue';
  notes: string | null;
}

interface HouseSlot {
  plot_number: number;
  status: string;
  house_model: string;
  land_size?: number | null;
}

interface AiMsg { role: "user" | "assistant"; text: string; }

interface CrmLog {
  id: string;
  contact_channel: string;
  call_status: string;
  call_note: string | null;
  created_at: string;
  photo_url: string | null;
}

interface ApprovalLog {
  id: string;
  workflow_type: string;
  source_doc_index: string;
  action_taken: string;
  created_at: string;
  amount: number | null;
}

const sourceColor: Record<string, string> = {
  Facebook: "bg-blue-500/20 text-blue-400",
  TikTok: "bg-pink-500/20 text-pink-400",
  Google: "bg-green-500/20 text-green-400",
  Referral: "bg-purple-500/20 text-purple-400",
};

const statusColor: Record<LeadStatus, string> = {
  "New Lead": "bg-gray-800/20 text-gray-400",
  "Contacted": "bg-gray-800/20 text-gray-400",
  "Site Visit": "bg-gray-800/20 text-gray-400",
  "Booking": "bg-yellow-900/20 text-yellow-400",
  "Contract": "bg-blue-900/20 text-blue-400",
  "Loan Approved": "bg-gray-800/20 text-gray-400",
  "Transfer": "bg-green-900/20 text-green-400",
  "Closed Deal": "bg-green-900/20 text-green-400",
  "Not Interested": "bg-aviva-secondary/15 text-aviva-secondary",
  "Unreachable": "bg-aviva-secondary/15 text-aviva-secondary",
};

const SOURCES = ["Facebook", "TikTok", "Google", "Instagram", "LINE OA", "Call in", "Referral", "Walk-in", "อื่นๆ"];
// ผลการติดต่อลูกค้า — 5 ข้อแรกคือผลการติดต่อ · 4 ข้อท้ายคือ "เหตุผลที่ลูกค้าไม่ไปต่อ"
// (ข้อเสนอแนะของเดียร์ ฝ่ายขาย · Pom อนุมัติ 1 ต.ค. 69)
const CALL_STATUSES = [
  "โทรติด-สนใจ", "โทรติด-ไม่สนใจ", "โทรไม่ติด", "นัดหมายแล้ว", "ส่ง LINE แล้ว",
  "ได้บ้านแล้ว", "เกินงบประมาณ", "ไม่สนใจ", "ชะลอการตัดสินใจ",
];
/** ผลการติดต่อที่แปลว่าลูกค้าไม่ไปต่อในรอบนี้ — ใช้เตือนให้จัดการวันนัดติดตามให้ถูก */
const CLOSING_CALL_STATUSES = ["ได้บ้านแล้ว", "เกินงบประมาณ", "ไม่สนใจ", "ชะลอการตัดสินใจ"];

function scoreColor(score: number) {
  if (score >= 80) return "text-green-400";
  if (score >= 60) return "text-yellow-400";
  return "text-red-400";
}

function formatBudget(n: number) {
  return `฿${(n / 1_000_000).toFixed(1)}M`;
}

function getChatLink(lead: Lead): string {
  if (lead.source === "TikTok") return `tiktok://user?username=${encodeURIComponent(lead.customer_name)}`;
  if (lead.source === "Instagram") return `instagram://user?username=${encodeURIComponent(lead.customer_name)}`;
  // LINE OA ของโครงการ (เปิดแชต OA — การแชตถึงลูกค้ารายบุคคลต้องผูก LINE userId ก่อน)
  return `https://line.me/R/ti/p/@avivaprivate`;
}

// จัดรูปแบบเบอร์โทรเป็น xxx-xxx-xxxx — ใช้ตัวเดียวกับคิวติดตามและ cron
// (เดิมฟังก์ชันนี้ตัดอักขระที่ไม่ใช่ตัวเลขทิ้งทั้งหมด ข้อความ "ไม่ให้เบอร์ติดต่อ" จึงหายไปเมื่อเปิดแก้ไข)
const formatPhone = normalizePhoneInput;

// คำนวณ AI Score จากความคืบหน้าใน pipeline + งบ + การมีนัดติดตาม (แทน hardcode เดิม)
const AI_STAGE_SCORE: Record<string, number> = {
  "New Lead": 20, Contacted: 35, "Site Visit": 50, Booking: 70,
  Contract: 82, "Loan Approved": 92, Transfer: 96, "Closed Deal": 100,
  "Not Interested": 0, Unreachable: 0,
};
function computeAiScore(status: string, budget: number, hasFollowUp: boolean): number {
  let s = AI_STAGE_SCORE[status] ?? 20;
  if (budget >= 5_000_000) s += 4;
  if (hasFollowUp) s += 4;
  return Math.min(100, s);
}

const emptyForm = {
  customer_name: "",
  assigned_to: "",
  phone: "",
  email: "",
  contact_channel: "",
  contact_handle: "",
  budget: "",
  source: "",
  status: "New Lead" as LeadStatus,
  notes: "",
  plot_number: "",
  next_follow_up_date: "",
  financing_type: "ไม่ระบุ",
  urgency: "ปกติ",
  delivery_date: "",
  transfer_appointment_date: "",
  contract_price: "",
  booking_deposit: "",   // ไม่ใส่ค่าตั้งต้น — พนักงานต้องกรอกยอดจริงเอง (Pom สั่ง 9 พ.ย. 69)
  contract_signed_date: "",
  loan_approved_date: "",
  booking_date: "",
  transfer_date: "",
  contact_address: "",
  marital_status: "",
  age_range: "",
  occupation: "",
  current_residence: "",
  product_interest: "",
  room_requirement: "",
  visit_reason: "",
  competitor_projects: "",
  budget_range: "",
  monthly_payment_range: "",
  probability: "",
  addr_detail: "",
  addr_province: "",
  addr_amphoe: "",
  addr_tambon: "",
  addr_zipcode: "",
  visit_date: "",
  visit_time: "",
  reported_by: "",
  reported_at: "",
};

type GeoData = Record<string, Record<string, Record<string, string>>>;

// Dropdown option sets (จากไฟล์ Excel รายงานการติดตามลูกค้า)
const OPT_MARITAL   = ["โสด", "สมรสไม่มีบุตร", "สมรสมีบุตร"];
const OPT_AGE       = ["ต่ำกว่า 26 ปี", "26-30 ปี", "31-35 ปี", "36-40 ปี", "41-45 ปี", "46-50 ปี", "51 ปีขึ้นไป"];
const OPT_OCCUP     = ["รับราชการ", "พนักงานบริษัทเอกชน", "บุคลากรทางการแพทย์", "เจ้าของธุรกิจ"];
const OPT_RESIDENCE = ["บ้านเดี่ยว", "บ้านแฝด", "ทาวน์เฮาส์", "คอนโด", "อพาร์ตเมนต์/หอพัก"];
const OPT_PRODUCT   = ["บ้านเดี่ยว AVA", "บ้านแฝด VIVA"];
const OPT_ROOM      = ["3 นอน 3 น้ำ 2 จอด", "4 นอน 3 น้ำ 2 จอด", "4 นอน 3 น้ำ 3 จอด", "4 นอน 4 น้ำ 3 จอด"];
const OPT_REASON    = ["ต้องการที่อยู่อาศัยกว้างขึ้น", "ต้องการอยู่อาศัยเป็นของตนเอง", "ต้องการสภาพแวดล้อมที่ดีขึ้น", "ต้องการความสะดวกในการเดินทาง"];
const OPT_BUDGET    = ["ต่ำกว่า 3 ล้านบาท", "3-3.99 ล้านบาท", "4-4.99 ล้านบาท", "5-5.99 ล้านบาท", "6-6.99 ล้านบาท", "7 ล้านบาทขึ้นไป"];
const OPT_PAYMENT   = ["ต่ำกว่า 10,000", "10,001-20,000", "20,001-30,000", "30,001-40,000", "40,001-50,000", "มากกว่า 50,000", "จ่ายสด"];
const OPT_PROB      = ["Low", "Medium", "High"];

// Select ที่มีตัวเลือก "อื่นๆ" → เผยช่องพิมพ์ข้อความเอง (เก็บค่าจริงลง field เดียว)
function SelectWithOther({ label, value, options, onChange }: { label: string; value: string; options: string[]; onChange: (v: string) => void }) {
  const selectVal = value === "" ? "" : (options.includes(value) ? value : "อื่นๆ");
  const inputCls = "w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50";
  return (
    <div>
      <label className="text-xs text-aviva-secondary mb-1 block">{label}</label>
      <select value={selectVal} onChange={e => onChange(e.target.value === "อื่นๆ" ? "อื่นๆ" : e.target.value)} className={inputCls}>
        <option value="">— เลือก —</option>
        {options.map(o => <option key={o} value={o}>{o}</option>)}
        <option value="อื่นๆ">อื่นๆ (พิมพ์เอง)</option>
      </select>
      {selectVal === "อื่นๆ" && (
        <input type="text" autoFocus value={value === "อื่นๆ" ? "" : value} onChange={e => onChange(e.target.value)}
          placeholder="ระบุข้อมูล..." className={inputCls + " mt-2"} />
      )}
    </div>
  );
}

const emptyCrmLog = { channel: "Phone", callStatus: "", note: "", photos: [] as File[] };

type MainTab = "pipeline" | "team" | "map";

export default function CRMPage() {
  const user = useCurrentUser();
  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  const [mainTab, setMainTab] = useState<MainTab>("pipeline");
  const [activeStage, setActiveStage] = useState<LeadStatus | "all">("all");
  const [search, setSearch] = useState("");
  const [allLeads, setAllLeads] = useState<Lead[]>([]);   // ทุกใบรวมใบซ้ำ — ใช้เฉพาะแถบ "ลูกค้าซ้ำ"
  const [quickFilter, setQuickFilter] = useState<QuickFilter>("none");
  // ค้นหาลูกค้าตาม "วันนัดติดตาม" (เดียร์ถาม 9 พ.ย. 69 — ลูกค้ากองรวมวันเดียวกันเป็นร้อยรายแล้วหาไม่เจอ)
  const [followupDate, setFollowupDate] = useState("");
  const [showDupPanel, setShowDupPanel] = useState(false);
  const [merging, setMerging] = useState<string | null>(null);
  // v8.11: คำขอรวมใบซ้ำที่รอผู้บริหารอนุมัติ (key = id ใบที่จะถูกรวม) · ใบตัวจริงที่ผู้ใช้เลือกเองในแต่ละกลุ่ม
  const [pendingMerges, setPendingMerges] = useState<Record<string, { primaryCode: string; doc: string }>>({});
  const [primaryPick, setPrimaryPick] = useState<Record<string, string>>({});
  // ช่อง "รวมกับใบอื่น" ในหน้ารายละเอียด — ผูกกับ id ลูกค้า จึงไม่ค้างข้ามคนเมื่อเปิดลูกค้ารายอื่น
  const [mergeDraft, setMergeDraft] = useState<{ leadId: string; code: string; reason: string }>({ leadId: "", code: "", reason: "" });
  // v8.12: คำขอแก้ไขข้อมูลลูกค้า (พนักงานเห็นของตัวเอง · ผู้บริหารเห็นทุกคน — คุมด้วย RLS)
  const [editReqs, setEditReqs] = useState<LeadEditRequest[]>([]);
  // กรองดูลูกค้าตามพนักงานขายที่ดูแล (คลิกจากแท็บผลงานทีม)
  const [assigneeFilter, setAssigneeFilter] = useState<string | null>(null);
  // รายชื่อพนักงานขายจากฐานข้อมูลพนักงาน (ใช้เป็นตัวเลือก dropdown ในฟอร์ม)
  const [salesStaff, setSalesStaff] = useState<{ full_name: string; nickname: string | null }[]>([]);
  const [period, setPeriod] = useState<Period>("all");
  const [dateStart, setDateStart] = useState("");
  const [dateEnd, setDateEnd] = useState("");
  const [leadsLimit, setLeadsLimit] = useState(10000);
  const [showModal, setShowModal] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const formSnapshotRef = useRef("");
  const [geo, setGeo] = useState<GeoData | null>(null);
  const [saving, setSaving] = useState(false);
  // กันกดปุ่ม "บันทึก" รัวบนมือถือ — ปุ่ม disabled ตาม state `saving` ซึ่งยังไม่ทันเป็น true
  // เพราะ handleSave มี await (เช็ค lost update) ก่อนถึง setSaving(true) · เจอจริง 7 พ.ย. 69:
  // CRM-0414 ถูกบันทึก 3 ครั้งในวินาทีเดียว (17:35:26) ลง audit_log ซ้ำ 3 แถว
  const savingRef = useRef(false);
  const stopSaving = () => { savingRef.current = false; setSaving(false); };
  const [selectedLead, setSelectedLead] = useState<Lead | null>(null);
  const [editingLead, setEditingLead] = useState<Lead | null>(null);
  /** ใครกรอก "วันจอง/วันโอน" ย้อนหลังได้ — ผู้บริหารเสมอ หรือฝ่ายขายเมื่อลูกค้ารายนี้ถูกปลดล็อกไว้ */
  /** คำขอแก้ไขของ "ฉัน" ที่ผู้บริหารอนุมัติแล้วและยังไม่หมดเวลา สำหรับลูกค้ารายนี้ (v8.12) */
  const activeReqFor = (lead: { id: string } | null | undefined): LeadEditRequest | undefined => {
    if (!lead || !user?.email || user.isManager) return undefined;
    const me = user.email.toLowerCase();
    return editReqs.find((r) => r.lead_id === lead.id && r.requested_by_email.toLowerCase() === me && isActiveEdit(r));
  };
  const editingReq = activeReqFor(editingLead);
  const canBackfillDates = !!user?.isManager || (!!editingLead && editUnlocked(editingLead))
    || (!!editingReq && editingReq.allowed_groups.includes("sale_dates"));
  const [crmLogLead, setCrmLogLead] = useState<Lead | null>(null);
  const [crmLogForm, setCrmLogForm] = useState(emptyCrmLog);
  const [savingLog, setSavingLog] = useState(false);
  const [kpiModal, setKpiModal] = useState<string | null>(null);
  const [showAI, setShowAI] = useState(false);
  const [aiMsgs, setAiMsgs] = useState<AiMsg[]>([{ role: "assistant", text: "สวัสดีค่ะ ฉัน AVIVA AI ช่วยวิเคราะห์ CRM และแนะนำการขายได้ค่ะ" }]);
  const [aiInput, setAiInput] = useState("");
  const [aiLoading, setAiLoading] = useState(false);
  const aiEndRef = useRef<HTMLDivElement>(null);
  const [houses, setHouses] = useState<HouseSlot[]>([]);
  const [salesActs, setSalesActs] = useState<{ id: string; activity_type: string; note: string | null; activity_date: string; photo_url: string | null; photo_urls: string[] | null; created_by_name: string | null }[]>([]);
  const [showActModal, setShowActModal] = useState(false);
  const [actForm, setActForm] = useState({ activity_type: "รับลูกค้า Walk-in", note: "", activity_date: thaiDateStr(), photos: [] as File[], onBehalfOf: "" });
  const [savingAct, setSavingAct] = useState(false);
  const [uploadingActPhoto, setUploadingActPhoto] = useState(false);
  const [uploadingLogPhoto, setUploadingLogPhoto] = useState(false);
  const [leadLogs, setLeadLogs] = useState<CrmLog[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [leadApprovals, setLeadApprovals] = useState<ApprovalLog[]>([]);
  const [loadingApprovals, setLoadingApprovals] = useState(false);
  const [custInsts, setCustInsts] = useState<CustomerInstallment[]>([]);
  const [loadingCustInsts, setLoadingCustInsts] = useState(false);
  const [payRef, setPayRef] = useState<Record<string, { ref: string; date: string }>>({});
  const [paySlip, setPaySlip] = useState<Record<string, File>>({});
  const [reportingId, setReportingId] = useState<string | null>(null);
  // แก้ยอด/วันครบกำหนดรายงวด — ราคาขายแต่ละแปลงไม่เท่ากัน (โปรโมชั่น/ส่วนลดตามช่วงเวลา)
  // สูตรมาตรฐานใช้เป็นค่าตั้งต้นเท่านั้น ยอดจริงต้องพิมพ์ทับได้ (Pom แจ้ง 24 ต.ค. 69)
  const [instEdit, setInstEdit] = useState<Record<string, { amount: string; due: string }>>({});
  const [toast, setToast] = useState<{ msg: string; type: ToastType } | null>(null);
  const [showReportModal, setShowReportModal] = useState(false);
  const [reportAutoItems, setReportAutoItems] = useState<AutoReportItem[]>([]);
  const [celebration, setCelebration] = useState<{ event: "booking" | "contract" | "loan" | "transfer"; customerName: string; plotNumber: number | null; amount: number | null; salesPerson?: string | null } | null>(null);
  const [mapPlotModal, setMapPlotModal] = useState<number | null>(null);

  // แสดง celebration ในจอตัวเอง + กระจาย realtime ให้เพื่อนร่วมงานทุกคน (#4)
  const celebrate = (c: NonNullable<typeof celebration>) => {
    setCelebration(c);
    broadcastCelebration({ ...(c as CelebrationPayload), byUserId: user?.id ?? null });
  };

  useEffect(() => {
    supabase.from("houses").select("plot_number,status,house_model,land_size")
      .eq("project_id", PROJECT_ID).order("plot_number")
      .then(({ data }) => setHouses((data ?? []) as HouseSlot[]));
    fetchSalesActs();
    // โหลดพนักงานฝ่ายขาย (active) มาเป็นตัวเลือก "พนักงานขายที่ดูแล"
    supabase.from("employees_directory").select("full_name,nickname,department,status")
      .then(({ data }) => {
        const sales = (data ?? []).filter((e: { department?: string | null }) =>
          (e.department ?? "").includes("ขาย") && !(e.department ?? "").includes("หลังการขาย"));
        setSalesStaff(sales.map((e: { full_name: string; nickname: string | null }) => ({ full_name: e.full_name, nickname: e.nickname })));
      });
  }, []);

  useEffect(() => {
    if (!selectedLead) { setLeadLogs([]); setLeadApprovals([]); setCustInsts([]); return; }
    setLoadingLogs(true);
    setLoadingApprovals(true);
    supabase.from("crm_logs")
      // crm_logs ใช้ PK log_id และเวลา contact_date (ไม่มีคอลัมน์ id/created_at) — ตั้งชื่อแฝงให้ตรงกับ interface CrmLog
      .select("id:log_id,contact_channel,call_status,call_note,created_at:contact_date,photo_url")
      .eq("lead_id", selectedLead.id)
      .order("contact_date", { ascending: false })
      .limit(10)
      .then(({ data }) => { setLeadLogs((data ?? []) as CrmLog[]); setLoadingLogs(false); });
    supabase.from("approval_logs")
      // approval_logs ใช้ PK approval_id (ไม่มีคอลัมน์ id)
      .select("id:approval_id,workflow_type,source_doc_index,action_taken,created_at,amount")
      .eq("source_record_id", selectedLead.id)
      .order("created_at", { ascending: false })
      .then(({ data }) => { setLeadApprovals((data ?? []) as ApprovalLog[]); setLoadingApprovals(false); });
    // Load customer installments
    setLoadingCustInsts(true);
    supabase.from("customer_installments")
      .select("*")
      .eq("lead_id", selectedLead.id)
      .order("installment_no")
      .then(({ data }) => { setCustInsts((data ?? []) as CustomerInstallment[]); setLoadingCustInsts(false); });
  }, [selectedLead]);

  const fetchSalesActs = () => {
    supabase.from("sales_activities").select("id,activity_type,note,activity_date,photo_url,photo_urls,created_by_name")
      .order("activity_date", { ascending: false }).limit(30)
      .then(({ data }) => setSalesActs((data ?? []) as { id: string; activity_type: string; note: string | null; activity_date: string; photo_url: string | null; photo_urls: string[] | null; created_by_name: string | null }[]));
  };

  const handleAddActivity = async () => {
    if (!actForm.activity_type) return;
    setSavingAct(true);
    let photoUrls: string[] = [];
    if (actForm.photos.length) {
      setUploadingActPhoto(true);
      photoUrls = await uploadPhotos("activity-photos", `activities/${Date.now()}`, actForm.photos);
      setUploadingActPhoto(false);
    }
    const byName = actForm.onBehalfOf.trim() || user?.full_name || user?.email || null;
    await supabase.from("sales_activities").insert({
      activity_type: actForm.activity_type,
      note: actForm.note || null,
      activity_date: actForm.activity_date,
      photo_url: photoUrls[0] ?? null,
      photo_urls: photoUrls,
      created_by_name: byName,
    });
    // Create in-app + LINE notifications for sales activity
    await notifyActivityLine(
      "ฝ่ายขาย",
      `กิจกรรมฝ่ายขาย: ${actForm.activity_type}`,
      `${byName ?? "ทีมขาย"} · ${new Date(actForm.activity_date).toLocaleDateString("th-TH", { day: "numeric", month: "short" })}${actForm.note ? ` — ${actForm.note}` : ""}`,
      "/sales/daily-log"
    );
    setSavingAct(false);
    setShowActModal(false);
    setActForm({ activity_type: "รับลูกค้า Walk-in", note: "", activity_date: thaiDateStr(), photos: [], onBehalfOf: "" });
    fetchSalesActs();
  };

  useEffect(() => { aiEndRef.current?.scrollIntoView({ behavior: "smooth" }); }, [aiMsgs]);

  const sendAiMsg = async () => {
    const msg = aiInput.trim();
    if (!msg || aiLoading) return;
    setAiInput("");
    setAiMsgs(p => [...p, { role: "user", text: msg }]);
    setAiLoading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch("/api/ai-chat", { method: "POST", headers: { "Content-Type": "application/json", ...(session?.access_token ? { "Authorization": `Bearer ${session.access_token}` } : {}) }, body: JSON.stringify({ message: msg }) });
      const data = await res.json();
      setAiMsgs(p => [...p, { role: "assistant", text: data.response ?? "ขออภัย ไม่สามารถตอบได้ค่ะ" }]);
    } catch {
      setAiMsgs(p => [...p, { role: "assistant", text: "ขออภัย เกิดข้อผิดพลาด กรุณาลองใหม่ค่ะ" }]);
    }
    setAiLoading(false);
  };

  const printQuote = (lead: Lead) => {
    const dateStr = new Date().toLocaleDateString("th-TH", { day: "numeric", month: "long", year: "numeric" });
    const plotStr = lead.plot_number ? `แปลงที่ ${lead.plot_number}` : "ยังไม่ระบุแปลง";
    const html = `<!DOCTYPE html><html lang="th"><head><meta charset="UTF-8">
      <title>ใบเสนอราคา — ${escapeHtml(lead.customer_name)}</title>
      <style>
        body{font-family:'IBM Plex Sans Thai','Noto Sans Thai',Arial,sans-serif;margin:0;padding:40px;color:#222;font-size:14px}
        .header{text-align:center;margin-bottom:24px}
        .logo{font-size:28px;font-weight:bold;letter-spacing:4px;color:#1E4A35}
        .sub{font-size:12px;color:#666;margin-top:4px}
        .title{font-size:18px;font-weight:bold;margin:20px 0 16px;border-bottom:2px solid #D4AF37;padding-bottom:8px;color:#1E4A35}
        table{width:100%;border-collapse:collapse;margin-bottom:16px}
        td{padding:8px 12px;border:1px solid #eee}
        td:first-child{background:#f9f7f0;font-weight:600;width:35%}
        .total-row td{background:#1E4A35;color:#D4AF37;font-size:16px;font-weight:bold}
        .footer{margin-top:40px;display:grid;grid-template-columns:1fr 1fr;gap:40px}
        .sign-block{text-align:center}
        .sign-line{border-top:1px solid #999;margin-top:48px;padding-top:8px;font-size:12px;color:#666}
        .badge{display:inline-block;background:#D4AF37;color:#1E4A35;padding:4px 12px;border-radius:20px;font-size:12px;font-weight:bold;margin-top:4px}
        .btns{position:fixed;top:16px;right:16px;display:flex;gap:8px}.btn{padding:8px 18px;border-radius:8px;border:none;font-size:13px;cursor:pointer;font-weight:600}.btn-p{background:#1E4A35;color:#D4AF37}.btn-c{background:#eee;color:#333}
        @media print{body{padding:20px}.no-print{display:none}.btns{display:none!important}}
      </style></head><body>
      <div class="header">
        <div class="logo">AVIVA Private</div>
        <div class="sub">หมู่บ้านจัดสรร AVIVA Private · ใบเสนอราคา</div>
      </div>
      <div class="title">ใบเสนอราคา</div>
      <table>
        <tr><td>วันที่</td><td>${dateStr}</td></tr>
        <tr><td>รหัสลูกค้า</td><td>${escapeHtml(lead.lead_code ?? "-")}</td></tr>
        <tr><td>ชื่อ-นามสกุล</td><td>${escapeHtml(lead.customer_name)}</td></tr>
        <tr><td>เบอร์โทรศัพท์</td><td>${escapeHtml(phoneForDocument(lead.phone))}</td></tr>
        <tr><td>แหล่งที่มา</td><td>${escapeHtml(lead.source)}</td></tr>
        <tr><td>สถานะ</td><td><span class="badge">${escapeHtml(lead.status)}</span></td></tr>
      </table>
      <div class="title">รายละเอียดสินค้า</div>
      <table>
        <tr><td>โครงการ</td><td>AVIVA Private</td></tr>
        <tr><td>แปลงที่สนใจ</td><td>${escapeHtml(plotStr)}</td></tr>
        <tr><td>งบประมาณลูกค้า (ที่แจ้งไว้)</td><td>฿${Number(lead.budget).toLocaleString()}</td></tr>
        <tr class="total-row"><td>ราคาเสนอขาย</td><td>฿${Number(lead.contract_price ?? lead.budget).toLocaleString()}</td></tr>
      </table>
      ${lead.notes ? `<div class="title">หมายเหตุ</div><p style="padding:8px 12px;background:#f9f7f0;border-radius:4px">${escapeHtml(lead.notes)}</p>` : ""}
      <div class="footer">
        <div class="sign-block"><div class="sign-line">ลงชื่อ พนักงานขาย<br>(_________________________)</div></div>
        <div class="sign-block"><div class="sign-line">ลงชื่อ ลูกค้า<br>(_________________________)<br>${escapeHtml(lead.customer_name)}</div></div>
      </div>
      <div class="btns"><button class="btn btn-p" onclick="window.print()">พิมพ์</button><button class="btn btn-c" onclick="window.close()">ปิด</button></div>
      </body></html>`;
    const w = window.open("", "_blank", "width=800,height=700");
    if (w) { w.document.write(html); w.document.close(); }
  };

  const printBookingLetter = (lead: Lead) => {
    const dateStr = new Date().toLocaleDateString("th-TH", { day: "numeric", month: "long", year: "numeric" });
    const plotStr = lead.plot_number ? `แปลงที่ ${lead.plot_number}` : "..........";
    // ใบจองต้องคิดจาก "ราคาขายที่ตกลง" เสมอ — งบประมาณลูกค้าเป็นแค่ตัวเลขคัดกรองตอนแรก
    const salePrice = Number(lead.contract_price ?? lead.budget ?? 0);
    const bookingDeposit = bookingDepositOf(lead.booking_deposit);
    const html = `<!DOCTYPE html><html lang="th"><head><meta charset="UTF-8">
      <title>ใบจอง — ${escapeHtml(lead.customer_name)}</title>
      <style>
        body{font-family:'IBM Plex Sans Thai','Noto Sans Thai',Arial,sans-serif;margin:0;padding:40px;color:#222;font-size:14px;line-height:1.8}
        .header{text-align:center;margin-bottom:24px}
        .logo{font-size:28px;font-weight:bold;letter-spacing:4px;color:#1E4A35}
        .doc-title{font-size:18px;font-weight:bold;text-align:center;margin:16px 0;color:#1E4A35;border:2px solid #D4AF37;display:inline-block;padding:4px 24px;border-radius:4px}
        .field{display:inline-block;border-bottom:1px solid #333;min-width:150px;text-align:center;padding:0 4px}
        p{margin:8px 0}
        .clause{margin:12px 0;padding-left:20px}
        .sign{display:grid;grid-template-columns:1fr 1fr;gap:60px;margin-top:40px}
        .sign-box{text-align:center}
        .sign-line{border-top:1px solid #999;margin-top:48px;padding-top:8px;font-size:12px;color:#666}
        .footer{margin-top:32px;font-size:11px;color:#999;text-align:center;border-top:1px solid #eee;padding-top:8px}
        .highlight{background:#fff9e6;border:1px solid #D4AF37;border-radius:4px;padding:8px 12px;margin:12px 0}
        .btns{position:fixed;top:16px;right:16px;display:flex;gap:8px}.btn{padding:8px 18px;border-radius:8px;border:none;font-size:13px;cursor:pointer;font-weight:600}.btn-p{background:#1E4A35;color:#D4AF37}.btn-c{background:#eee;color:#333}
        @media print{body{padding:20px}.btns{display:none!important}}
      </style></head><body>
      <div class="header">
        <div class="logo">AVIVA Private</div>
        <div style="font-size:12px;color:#666;margin-top:4px">หมู่บ้านจัดสรร AVIVA Private</div>
      </div>
      <div style="text-align:center"><span class="doc-title">ใบจองซื้อบ้าน</span></div>
      <p style="text-align:right">วันที่ <span class="field">${dateStr}</span></p>
      <p>ข้าพเจ้า <span class="field" style="min-width:200px">${escapeHtml(lead.customer_name)}</span></p>
      <p>เบอร์โทรศัพท์ <span class="field">${escapeHtml(phoneForDocument(lead.phone))}</span></p>
      <p>ขอจองซื้อบ้านหมู่บ้านจัดสรร <strong>AVIVA Private</strong> หมายเลขแปลง <span class="field">${escapeHtml(plotStr)}</span></p>
      <div class="highlight">
        <p><strong>ราคาขาย:</strong> ฿<span class="field" style="min-width:120px">${salePrice.toLocaleString()}</span> (${numberToThai(salePrice)})</p>
        <p><strong>เงินจอง:</strong> ฿<span class="field" style="min-width:120px">${bookingDeposit.toLocaleString()}</span> (${numberToThai(bookingDeposit)})</p>
      </div>
      <div class="clause">
        <p><strong>เงื่อนไขการจอง:</strong></p>
        <p>1. เงินจองนี้เป็นส่วนหนึ่งของราคาขายและจะนำไปหักจากราคาบ้าน</p>
        <p>2. หากผู้จองยกเลิก บริษัทขอสงวนสิทธิ์ในการคืนเงินจองตามระเบียบ</p>
        <p>3. บริษัทจะดำเนินการจัดทำสัญญาจะซื้อจะขายภายใน 30 วัน</p>
        <p>4. ผู้จองต้องจัดเตรียมเอกสารสำหรับขอสินเชื่อตามที่บริษัทแจ้ง</p>
      </div>
      <div class="sign">
        <div class="sign-box"><div class="sign-line">ลงชื่อผู้จอง<br>(_________________________)<br>${escapeHtml(lead.customer_name)}</div></div>
        <div class="sign-box"><div class="sign-line">ลงชื่อตัวแทนบริษัท<br>(_________________________)<br>บริษัท อลิสา พร็อพเพอร์ตี้ ดีเวลลอปเม้นท์ จำกัด</div></div>
      </div>
      <div class="footer">${COMPANY.name} · เลขทะเบียน ${COMPANY.tax_id} · โทร ${COMPANY.phone} · ${COMPANY.estate} · ${new Date().toLocaleDateString("th-TH")} · รหัส: ${escapeHtml(lead.lead_code ?? lead.id.slice(0,8))}</div>
      <div class="btns"><button class="btn btn-p" onclick="window.print()">พิมพ์</button><button class="btn btn-c" onclick="window.close()">ปิด</button></div>
      </body></html>`;
    const w = window.open("", "_blank", "width=800,height=700");
    if (w) { w.document.write(html); w.document.close(); }
  };

  const printContract = (lead: Lead) => {
    const dateStr = lead.contract_signed_date
      ? new Date(lead.contract_signed_date).toLocaleDateString("th-TH", { day: "numeric", month: "long", year: "numeric" })
      : new Date().toLocaleDateString("th-TH", { day: "numeric", month: "long", year: "numeric" });
    const plotStr = lead.plot_number ? `แปลงที่ ${lead.plot_number}` : "..........";
    const price = Number(lead.contract_price ?? lead.budget ?? 0);
    const deposit = Math.round(price * PAYMENT_PLAN.contract);
    const remaining = price - deposit;
    const html = `<!DOCTYPE html><html lang="th"><head><meta charset="UTF-8">
      <title>สัญญาจะซื้อจะขาย — ${escapeHtml(lead.customer_name)}</title>
      <style>
        body{font-family:'IBM Plex Sans Thai','Noto Sans Thai',Arial,sans-serif;margin:0;padding:40px;color:#222;font-size:14px;line-height:2}
        .header{text-align:center;margin-bottom:24px}
        .logo{font-size:26px;font-weight:bold;letter-spacing:4px;color:#1E4A35}
        .doc-title{font-size:16px;font-weight:bold;text-align:center;margin:16px 0;color:#1E4A35;border:2px solid #D4AF37;display:inline-block;padding:4px 24px;border-radius:4px}
        .field{display:inline-block;border-bottom:1px solid #333;min-width:160px;text-align:center;padding:0 4px}
        p{margin:6px 0}
        .clause{margin:10px 0;padding-left:20px}
        .clause-num{font-weight:bold;margin-top:14px}
        .sign{display:grid;grid-template-columns:1fr 1fr;gap:60px;margin-top:50px}
        .sign-box{text-align:center}
        .sign-line{border-top:1px solid #999;margin-top:56px;padding-top:8px;font-size:12px;color:#666}
        .highlight{background:#fff9e6;border:1px solid #D4AF37;border-radius:4px;padding:10px 14px;margin:14px 0}
        .footer{margin-top:32px;font-size:11px;color:#999;text-align:center;border-top:1px solid #eee;padding-top:8px}
        .btns{position:fixed;top:16px;right:16px;display:flex;gap:8px}.btn{padding:8px 18px;border-radius:8px;border:none;font-size:13px;cursor:pointer;font-weight:600}.btn-p{background:#1E4A35;color:#D4AF37}.btn-c{background:#eee;color:#333}
        @media print{body{padding:20px}.btns{display:none!important}}
      </style></head><body>
      <div class="header">
        <div class="logo">AVIVA Private</div>
        <div style="font-size:12px;color:#666;margin-top:4px">หมู่บ้านจัดสรร AVIVA Private</div>
      </div>
      <div style="text-align:center"><span class="doc-title">สัญญาจะซื้อจะขาย</span></div>
      <p style="text-align:right">ทำ ณ วันที่ <span class="field">${dateStr}</span></p>
      <p>สัญญาฉบับนี้ทำขึ้นระหว่าง <strong>บริษัท อลิสา พร็อพเพอร์ตี้ ดีเวลลอปเม้นท์ จำกัด</strong> เลขทะเบียน ${COMPANY.tax_id} โทร ${COMPANY.phone} ซึ่งต่อไปในสัญญานี้จะเรียกว่า <strong>"ผู้จะขาย"</strong></p>
      <p>กับ <span class="field" style="min-width:200px">${escapeHtml(lead.customer_name)}</span> เบอร์โทรศัพท์ <span class="field">${escapeHtml(phoneForDocument(lead.phone))}</span> ซึ่งต่อไปในสัญญานี้จะเรียกว่า <strong>"ผู้จะซื้อ"</strong></p>
      <div class="highlight">
        <p><strong>ทรัพย์สินที่ซื้อขาย:</strong> บ้านพร้อมที่ดิน โครงการ AVIVA Private ${escapeHtml(COMPANY.estate)} หมายเลขแปลง <strong>${escapeHtml(plotStr)}</strong></p>
        <p><strong>ราคาซื้อขาย:</strong> ฿${price.toLocaleString()} (${numberToThai(price)})</p>
        <p><strong>เงินมัดจำ (5%):</strong> ฿${deposit.toLocaleString()} ชำระในวันทำสัญญา</p>
        <p><strong>ส่วนที่เหลือ:</strong> ฿${remaining.toLocaleString()} ชำระตามงวดงานก่อสร้างหรือตามที่ตกลง</p>
        ${lead.delivery_date ? `<p><strong>กำหนดส่งมอบ:</strong> ${new Date(lead.delivery_date).toLocaleDateString("th-TH", { day: "numeric", month: "long", year: "numeric" })}</p>` : ""}
        ${lead.financing_type && lead.financing_type !== "ไม่ระบุ" ? `<p><strong>รูปแบบการชำระ:</strong> ${escapeHtml(lead.financing_type)}</p>` : ""}
      </div>
      <div class="clause">
        <p class="clause-num">ข้อ 1. การโอนกรรมสิทธิ์</p>
        <p>ผู้จะขายตกลงจะโอนกรรมสิทธิ์ในทรัพย์สินที่ระบุข้างต้นให้แก่ผู้จะซื้อ เมื่อผู้จะซื้อชำระราคาครบถ้วนแล้ว</p>
        <p class="clause-num">ข้อ 2. การชำระราคา</p>
        <p>ผู้จะซื้อตกลงชำระราคาซื้อขายตามงวดงานก่อสร้าง หรือตามตารางชำระที่บริษัทกำหนด</p>
        <p class="clause-num">ข้อ 3. ความรับผิดชอบของผู้จะขาย</p>
        <p>ผู้จะขายรับประกันว่าทรัพย์สินที่ขายปลอดจากภาระผูกพัน และจะดำเนินการให้ครบถ้วนตามแบบมาตรฐาน</p>
        <p class="clause-num">ข้อ 4. การผิดสัญญา</p>
        <p>หากฝ่ายใดผิดสัญญา ฝ่ายที่เสียหายมีสิทธิ์บอกเลิกสัญญาและเรียกค่าเสียหายได้ตามกฎหมาย</p>
        <p class="clause-num">ข้อ 5. การประกัน</p>
        <p>ผู้จะขายรับประกันงานก่อสร้างเป็นเวลา 1 ปี นับแต่วันที่ส่งมอบ สำหรับโครงสร้าง 5 ปี</p>
      </div>
      <div class="sign">
        <div class="sign-box"><div class="sign-line">ลงชื่อผู้จะซื้อ<br>(_________________________)<br>${escapeHtml(lead.customer_name)}</div></div>
        <div class="sign-box"><div class="sign-line">ลงชื่อผู้จะขาย<br>(_________________________)<br>บริษัท อลิสา พร็อพเพอร์ตี้ ดีเวลลอปเม้นท์ จำกัด</div></div>
      </div>
      <div class="footer">${COMPANY.name} · เลขทะเบียน ${COMPANY.tax_id} · โทร ${COMPANY.phone} · ${COMPANY.estate} · รหัส: ${escapeHtml(lead.lead_code ?? lead.id.slice(0,8))}</div>
      <div class="btns"><button class="btn btn-p" onclick="window.print()">พิมพ์</button><button class="btn btn-c" onclick="window.close()">ปิด</button></div>
      </body></html>`;
    const w = window.open("", "_blank", "width=800,height=750");
    if (w) { w.document.write(html); w.document.close(); }
  };

  // พิมพ์ใบแจ้งหนี้ลูกค้า (ตามตารางผ่อนชำระงวด)
  const printInvoice = (lead: Lead, insts: CustomerInstallment[]) => {
    const total = insts.reduce((s, i) => s + Number(i.amount), 0);
    const paid = insts.filter(i => i.status === "paid").reduce((s, i) => s + Number(i.amount), 0);
    const remaining = total - paid;
    const baht = (n: number) => Number(n).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const rows = insts.map((i, idx) => `<tr><td class="c">${idx + 1}</td><td>${escapeHtml(i.name)}</td><td class="c">${i.due_date ? new Date(i.due_date).toLocaleDateString("th-TH") : "-"}</td><td class="r">${baht(i.amount)}</td><td class="c">${i.status === "paid" ? "ชำระแล้ว" : "ค้างชำระ"}</td></tr>`).join("");
    const docNo = `INV-${(lead.lead_code ?? lead.id.slice(0, 6)).replace(/[^A-Za-z0-9]/g, "")}`;
    const html = `<!doctype html><html lang="th"><head><meta charset="utf-8"><title>ใบแจ้งหนี้ ${escapeHtml(lead.customer_name)}</title>
    <style>
      body{font-family:'Sarabun','TH Sarabun New',sans-serif;color:#1a1a1a;max-width:780px;margin:24px auto;padding:0 24px;font-size:14px}
      .hd{text-align:center;border-bottom:2px solid #1E4A35;padding-bottom:8px;margin-bottom:6px}
      .hd h1{margin:2px 0;font-size:20px;color:#1E4A35}
      .meta{display:flex;justify-content:space-between;margin:10px 0;font-size:13px}
      table{width:100%;border-collapse:collapse;margin-top:8px}
      th,td{border:1px solid #999;padding:6px 8px;font-size:13px}
      th{background:#f0ece1}
      .r{text-align:right}.c{text-align:center}
      .sum{margin-top:10px;display:flex;justify-content:flex-end}
      .sum table{width:auto}
      .btns{position:fixed;top:10px;right:10px}
      button{padding:8px 14px;margin-left:6px;border:0;border-radius:6px;cursor:pointer}
      .p{background:#1E4A35;color:#fff}.cc{background:#ccc}
      @media print{.btns{display:none}}
    </style></head><body>
    <div class="btns"><button class="p" onclick="window.print()">พิมพ์</button><button class="cc" onclick="window.close()">ปิด</button></div>
    <div class="hd"><h1>ใบแจ้งหนี้ / Invoice</h1><p>${escapeHtml(COMPANY.name)}</p><p style="font-size:12px;color:#555">เลขประจำตัวผู้เสียภาษี ${escapeHtml(COMPANY.tax_id)} · โทร ${escapeHtml(COMPANY.phone)}</p></div>
    <div class="meta"><div><b>ลูกค้า:</b> ${escapeHtml(lead.customer_name)}<br><b>โทร:</b> ${escapeHtml(phoneForDocument(lead.phone))}${lead.plot_number ? `<br><b>แปลงที่:</b> ${lead.plot_number}` : ""}</div><div class="r"><b>เลขที่:</b> ${docNo}<br><b>วันที่:</b> ${new Date().toLocaleDateString("th-TH")}</div></div>
    <table><thead><tr><th class="c">งวด</th><th>รายการ</th><th class="c">ครบกำหนด</th><th class="r">จำนวนเงิน (บาท)</th><th class="c">สถานะ</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="sum"><table>
      <tr><td>รวมทั้งสิ้น</td><td class="r">${baht(total)}</td></tr>
      <tr><td>ชำระแล้ว</td><td class="r">${baht(paid)}</td></tr>
      <tr><td><b>คงเหลือ</b></td><td class="r"><b>${baht(remaining)}</b></td></tr>
    </table></div>
    <p style="text-align:center;color:#888;font-size:11px;margin-top:28px">ออกโดยระบบ AVIVA ONE · ${new Date().toLocaleDateString("th-TH")}</p>
    </body></html>`;
    const w = window.open("", "_blank", "width=820,height=900");
    if (w) { w.document.write(html); w.document.close(); }
  };

  /** คำขอรวมใบซ้ำที่ยังรออนุมัติ — ใช้แสดงป้าย "รอผู้บริหารอนุมัติ" และกันส่งคำขอซ้ำ (v8.11) */
  const fetchPendingMerges = async () => {
    const { data } = await supabase.from("approval_logs")
      .select("source_record_id, source_doc_index")
      .eq("workflow_type", LEAD_MERGE_WORKFLOW).eq("action_taken", "Pending");
    const map: Record<string, { primaryCode: string; doc: string }> = {};
    for (const r of (data ?? []) as { source_record_id: string | null; source_doc_index: string | null }[]) {
      const codes = parseMergeCodes(r.source_doc_index);
      if (r.source_record_id && codes) map[r.source_record_id] = { primaryCode: codes.primaryCode, doc: r.source_doc_index ?? "" };
    }
    setPendingMerges(map);
  };

  /** คำขอแก้ไขข้อมูลที่ยังไม่จบ + ที่จบภายใน 7 วัน · ตัวที่หมดเวลาแล้วส่งตรวจให้ทันที (v8.12) */
  const fetchEditRequests = async () => {
    const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const load = async () => {
      const { data } = await supabase.from("lead_edit_requests").select("*")
        .or(`status.in.(pending,editing,submitted),updated_at.gte."${since}"`);
      return (data ?? []) as LeadEditRequest[];
    };
    let rows = await load();
    if (user?.email && await processExpiredEditRequests(supabase, rows, { email: user.email, isManager: !!user.isManager }) > 0) {
      rows = await load();
    }
    setEditReqs(rows);
  };

  const fetchLeads = async (start: string, end: string, limit = 10000) => {
    setLoading(true);
    try {
      let q = supabase.from("leads").select("*").eq("project_id", PROJECT_ID);
      if (start) q = q.gte("created_at_default", start);
      if (end) q = q.lte("created_at_default", end + "T23:59:59");
      const { data, error } = await q.order("created_at_default", { ascending: false }).limit(limit);
      // ห้ามล้มเหลวเงียบ (QA-STANDARD ส่วน D) — เดิมโหลดพลาดแล้วค้างรายชื่อเก่าไว้โดยผู้ใช้ไม่รู้
      if (error) { setToast({ msg: thaiDbError(error, "โหลดรายชื่อลูกค้า"), type: "error" }); return; }
      const rows = (data as Lead[]) ?? [];
      setAllLeads(rows);
      // `leads` = ใบที่นับยอดได้ -> ตัดใบที่ยืนยันว่าซ้ำออกตั้งแต่ต้นทาง
      // ทำที่นี่จุดเดียว ทุกการนับในหน้านี้จึงไม่นับลูกค้ารายเดียวซ้ำ 2 ครั้งเอง
      // (ถ้าไปกรองทีละจุดจะพลาดบางจุดแน่ ๆ — มีที่นับยอดเกิน 15 แห่งในไฟล์นี้)
      setLeads(rows.filter((l) => !l.duplicate_of));
      fetchPendingMerges(); // ป้าย "รอผู้บริหารอนุมัติรวม" ต้องตรงกับรายชื่อชุดเดียวกัน (v8.11)
      fetchEditRequests();  // สถานะคำขอแก้ไขข้อมูล (v8.12)
    } catch (e) {
      setToast({ msg: thaiDbError(e as { message?: string }, "โหลดรายชื่อลูกค้า"), type: "error" });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setLeadsLimit(10000);
    fetchLeads(dateStart, dateEnd, 10000);
  }, [dateStart, dateEnd]);


  // ── Real-time (2.1): ทุกจอของเซลส์เห็นสถานะแปลง/ลีดตรงกันสด ๆ ไม่ต้องรีเฟรชเอง ──
  const rtRangeRef = useRef({ start: dateStart, end: dateEnd, limit: 10000 });
  useEffect(() => { rtRangeRef.current = { start: dateStart, end: dateEnd, limit: leadsLimit }; }, [dateStart, dateEnd, leadsLimit]);
  useEffect(() => {
    const reloadHouses = () =>
      supabase.from("houses").select("plot_number,status,house_model,land_size")
        .eq("project_id", PROJECT_ID).order("plot_number")
        .then(({ data }) => setHouses((data ?? []) as HouseSlot[]));
    const ch = supabase
      .channel("crm_realtime")
      .on("postgres_changes", { event: "*", schema: "public", table: "leads" }, () => {
        const r = rtRangeRef.current; fetchLeads(r.start, r.end, r.limit);
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "houses" }, reloadHouses)
      .subscribe();
    return () => { supabase.removeChannel(ch); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handlePeriodChange = (p: Period, start: string, end: string) => {
    setPeriod(p);
    setDateStart(start);
    setDateEnd(end);
  };

  // กลุ่มที่ "น่าจะ" เป็นลูกค้ารายเดียวกัน — ระบบเสนอ คนยืนยัน (ไม่รวมให้เอง)
  const dupGroups = useMemo(() => findDuplicateGroups(allLeads as DupLead[]), [allLeads]);
  const mergedLeads = useMemo(() => allLeads.filter((l) => l.duplicate_of), [allLeads]);

  const stageCounts = useMemo(() => Object.fromEntries(
    crmStages.map((s) => [s, leads.filter((l) => l.status === s).length])
  ) as Record<LeadStatus, number>, [leads]);

  const filtered = useMemo(() => leads.filter(
    (l) => (activeStage === "all" || l.status === activeStage)
      // ค้นหาได้ทุกช่อง: ชื่อ · รหัส · เบอร์ · ชื่อในแชต · เลขแปลง · พนักงานขาย · สถานะ ฯลฯ
      // (เดิมค้นได้แค่ชื่อ และ case-sensitive — Pom แจ้ง 9 พ.ย. 69)
      && matchLead(l, search)
      // ต้องใช้สูตรเดียวกับการจัดกลุ่มในตารางผลงานทีม ไม่งั้นแตะการ์ดแล้วกรองไม่เจอใคร
      && (!assigneeFilter || ((l.assigned_to ?? "").trim() || UNOWNED_LABEL) === assigneeFilter)
      && matchQuickFilter(l, quickFilter)
      && (!followupDate || l.next_follow_up_date === followupDate)
  ), [leads, activeStage, search, assigneeFilter, quickFilter, followupDate]);

  // วันนัดติดตามที่มีลูกค้ากองรวมกันมาก — แสดงเป็นปุ่มให้แตะเลือกวันได้เลย ไม่ต้องเดาว่าวันไหน
  // (เจอจริง 11 พ.ย. 69: 31 ธ.ค. 69 = 60 ราย · 31 ม.ค. 70 = 38 ราย · 29 ต.ค. 69 = 30 ราย เลยนัดแล้ว)
  const followupClumps = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of leads) {
      const d = l.next_follow_up_date;
      if (!d) continue;
      m.set(d, (m.get(d) ?? 0) + 1);
    }
    return [...m.entries()].filter(([, n]) => n >= 5).sort((a, b) => b[1] - a[1]).slice(0, 8);
  }, [leads]);

  // จำกัดจำนวนการ์ดที่ render พร้อมกัน (กัน DOM ใหญ่จน Safari มือถือหน่วยความจำเต็ม/เด้ง)
  // แสดงทีละชุด แล้วกด "แสดงเพิ่ม" — รีเซ็ตเป็นชุดแรกเมื่อเปลี่ยนตัวกรอง/ค้นหา
  const PAGE_SIZE = 40;
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  useEffect(() => { setVisibleCount(PAGE_SIZE); }, [activeStage, search, leads, assigneeFilter, quickFilter, followupDate]);

  const teamStats = useMemo(() => {
    const groups = new Map<string, Lead[]>();
    leads.forEach((lead) => {
      // เดิมใช้ `assigned_to || source` -> ลูกค้าที่ไม่มีเจ้าของจะถูกจัดกลุ่มด้วย "ช่องทางที่มา"
      // ทำให้ตารางผลงานทีมขึ้นแถวชื่อ "Facebook" ปนอยู่กับพนักงานขายจริง พร้อมยอดปิดการขายของตัวเอง
      // (ต.ค. 69 เจอจริง 8 รายการ) -> ต้องแยกเป็น "ยังไม่มีเจ้าของ" ให้เห็นว่าไม่ใช่ผลงานของใคร
      const key = (lead.assigned_to ?? "").trim() || UNOWNED_LABEL;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(lead);
    });
    return Array.from(groups.entries())
      .map(([name, ml]) => ({
        name,
        total: ml.length,
        siteVisit: ml.filter((l) => l.status === "Site Visit").length,
        booking: ml.filter((l) => l.status === "Booking").length,
        closed: ml.filter((l) => l.status === "Closed Deal").length,
        revenue: ml.filter((l) => l.status === "Closed Deal").reduce((s, l) => s + Number(l.contract_price ?? l.budget), 0),
        closeRate: ml.length > 0 ? Math.round((ml.filter((l) => l.status === "Closed Deal").length / ml.length) * 100) : 0,
      }))
      // จัดอันดับ leaderboard: ยอดขายเป็นหลัก → จำนวนปิดการขาย → อัตราปิด
      // กอง "ยังไม่มีเจ้าของ" ไม่ใช่คน จึงไม่เข้าร่วมจัดอันดับ ให้ไปอยู่ท้ายสุดเสมอ
      .sort((a, b) => {
        if (a.name === UNOWNED_LABEL) return 1;
        if (b.name === UNOWNED_LABEL) return -1;
        return b.revenue - a.revenue || b.closed - a.closed || b.closeRate - a.closeRate;
      });
  }, [leads]);

  // KPI สรุปภาพรวมทีมขาย (ใช้หัวแท็บผลงานทีม)
  const teamKpi = useMemo(() => {
    const revenue = teamStats.reduce((s, t) => s + t.revenue, 0);
    const closed = teamStats.reduce((s, t) => s + t.closed, 0);
    const booking = teamStats.reduce((s, t) => s + t.booking, 0);
    // "อัตราปิดเฉลี่ย" และ "ผู้ทำยอดสูงสุด" ต้องคิดจากพนักงานขายจริงเท่านั้น
    // ไม่งั้นกองที่ยังไม่มีเจ้าของจะไปถ่วง/ดันค่าเฉลี่ยทั้งที่ไม่ใช่ผลงานของใคร
    const people = teamStats.filter((t) => t.name !== UNOWNED_LABEL);
    const avgClose = people.length > 0 ? Math.round(people.reduce((s, t) => s + t.closeRate, 0) / people.length) : 0;
    return { revenue, closed, booking, avgClose, top: people[0]?.name ?? "—" };
  }, [teamStats]);

  const closedCount = stageCounts["Closed Deal"] ?? 0;
  const closeRate = leads.length > 0 ? Math.round((closedCount / leads.length) * 100) : 0;

  const openEdit = (lead: Lead, e: React.MouseEvent) => {
    e.stopPropagation();
    if (lead.status === "Closed Deal" && !(user?.isManager) && !editUnlocked(lead) && !activeReqFor(lead)) {
      setToast({ msg: "ลูกค้าที่โอนแล้ว แก้ไขได้เฉพาะฝ่ายบริหาร — ถ้าต้องแก้ ให้เปิดรายละเอียดลูกค้าแล้วกด \u201cขอแก้ไขข้อมูลลูกค้ารายนี้\u201d", type: "error" });
      return;
    }
    setEditingLead(lead);
    setForm({ customer_name: lead.customer_name, assigned_to: lead.assigned_to ?? "", phone: lead.phone, email: lead.email ?? "", contact_channel: lead.contact_channel ?? "", contact_handle: lead.contact_handle ?? "", budget: String(lead.budget), source: lead.source, status: lead.status, notes: lead.notes ?? "", plot_number: lead.plot_number ? String(lead.plot_number) : "", next_follow_up_date: lead.next_follow_up_date ?? "", financing_type: lead.financing_type ?? "ไม่ระบุ", urgency: lead.urgency ?? "ปกติ", delivery_date: lead.delivery_date ?? "", transfer_appointment_date: lead.transfer_appointment_date ?? "", contract_price: lead.contract_price ? String(lead.contract_price) : "", booking_deposit: lead.booking_deposit != null ? String(lead.booking_deposit) : "", contract_signed_date: lead.contract_signed_date ?? "", loan_approved_date: lead.loan_approved_date ?? "", booking_date: lead.booking_date ?? "", transfer_date: lead.transfer_date ?? "", contact_address: lead.contact_address ?? "", marital_status: lead.marital_status ?? "", age_range: lead.age_range ?? "", occupation: lead.occupation ?? "", current_residence: lead.current_residence ?? "", product_interest: lead.product_interest ?? "", room_requirement: lead.room_requirement ?? "", visit_reason: lead.visit_reason ?? "", competitor_projects: lead.competitor_projects ?? "", budget_range: lead.budget_range ?? "", monthly_payment_range: lead.monthly_payment_range ?? "", probability: lead.probability ?? "", addr_detail: lead.addr_detail ?? "", addr_province: lead.addr_province ?? "", addr_amphoe: lead.addr_amphoe ?? "", addr_tambon: lead.addr_tambon ?? "", addr_zipcode: lead.addr_zipcode ?? "", visit_date: lead.visit_date ?? "", visit_time: lead.visit_time ?? "", reported_by: lead.reported_by ?? "", reported_at: lead.reported_at ?? "" });
    setShowModal(true);
  };

  const openCall = (lead: Lead, e: React.MouseEvent) => {
    e.stopPropagation();
    // Click-to-call: เปิด dialer ของเครื่องด้วยเบอร์ลูกค้า แล้วเปิดฟอร์มบันทึกผลการโทร
    // เบอร์ที่ใช้ไม่ได้ (ว่าง หรือ "ไม่ให้เบอร์ติดต่อ") ห้ามเปิด dialer — เปิดฟอร์มบันทึกผลอย่างเดียว
    if (isUsablePhone(lead.phone)) window.location.href = `tel:${(lead.phone ?? "").replace(/\D/g, "")}`;
    setCrmLogLead(lead);
    setCrmLogForm({ channel: "Phone", callStatus: "", note: "", photos: [] });
  };

  const openChat = (lead: Lead, e: React.MouseEvent) => {
    e.stopPropagation();
    const channel = ["TikTok", "Instagram"].includes(lead.source) ? lead.source : "LINE";
    // Click-to-chat: เปิดแอปแชตตามช่องทาง แล้วเปิดฟอร์มบันทึกผลการติดต่อ
    const link = getChatLink(lead);
    if (link) window.open(link, "_blank");
    setCrmLogLead(lead);
    setCrmLogForm({ channel, callStatus: "", note: "", photos: [] });
  };

  const saveCrmLog = async () => {
    if (!crmLogLead || !crmLogForm.callStatus) return;
    setSavingLog(true);
    let photoUrls: string[] = [];
    if (crmLogForm.photos.length) {
      setUploadingLogPhoto(true);
      photoUrls = await uploadPhotos("crm-photos", `logs/${Date.now()}`, crmLogForm.photos);
      setUploadingLogPhoto(false);
    }
    await supabase.from("crm_logs").insert({ lead_id: crmLogLead.id, contact_channel: crmLogForm.channel, call_status: crmLogForm.callStatus, call_note: crmLogForm.note, photo_url: photoUrls[0] ?? null, photo_urls: photoUrls });
    await supabase.from("leads").update({ last_contact_date: thaiDateStr() }).eq("id", crmLogLead.id);
    await createNotification({
      type: "info",
      title: `ติดต่อลูกค้า: ${crmLogLead.customer_name}`,
      message: `${crmLogForm.channel} · ${crmLogForm.callStatus}${crmLogForm.note ? ` — ${crmLogForm.note}` : ""} โดย ${user?.full_name ?? user?.email ?? "ทีมขาย"}`,
      from_dept: "ฝ่ายขาย",
      to_dept: "ผู้บริหาร",
    });
    setSavingLog(false);
    setCrmLogLead(null);
    setCrmLogForm(emptyCrmLog);
    fetchLeads(dateStart, dateEnd, leadsLimit);
  };

  const openAdd = () => {
    setEditingLead(null);
    // ตั้งวันนัดติดตามเริ่มต้น +3 วัน ให้อัตโนมัติ (แก้ได้) — ลดแรงเสียดทานจากการบังคับกรอก
    const defaultFollowUp = thaiDateOf(new Date(Date.now() + 3 * 86400_000));
    setForm({ ...emptyForm, next_follow_up_date: defaultFollowUp });
    setShowModal(true);
  };

  // จับ snapshot ของฟอร์มตอนเปิด modal เพื่อตรวจว่ามีการแก้ไขที่ยังไม่บันทึกหรือไม่
  useEffect(() => {
    if (showModal) formSnapshotRef.current = JSON.stringify(form);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showModal]);

  // โหลดชุดข้อมูลที่อยู่ไทย (จังหวัด/อำเภอ/ตำบล/ZIP) ครั้งเดียวเมื่อเปิดฟอร์ม
  useEffect(() => {
    if (showModal && !geo) {
      fetch("/thai-geo.json").then(r => r.json()).then(setGeo).catch(() => {});
    }
  }, [showModal, geo]);

  // Deep-link จากแจ้งเตือน: /crm?lead=<id> → เปิดรายละเอียดลูกค้านั้น
  useEffect(() => {
    const leadId = new URLSearchParams(window.location.search).get("lead");
    if (!leadId) return;
    window.history.replaceState(null, "", "/crm");
    supabase.from("leads").select("*").eq("id", leadId).maybeSingle().then(({ data }) => {
      if (data) setSelectedLead(data as Lead);
    });
  }, []);

  // ขอปิดฟอร์ม — ถ้ามีข้อมูลที่ยังไม่บันทึก ให้ถามยืนยันก่อน
  const requestCloseModal = () => {
    if (JSON.stringify(form) !== formSnapshotRef.current) setConfirmDiscard(true);
    else setShowModal(false);
  };

  const createDefaultCustInsts = async (lead: Lead) => {
    if (custInsts.length > 0) return;
    // ห้ามใช้ "งบประมาณที่ลูกค้าตั้งไว้" (budget) แทนราคาขาย — คนละเรื่องกัน
    // เคยพังจริง: CRM-0325 budget = 4.5 (หมายถึง 4.5 ล้าน) กลายเป็นงวดจอง ฿4.50
    const price = Number(lead.contract_price) || 0;
    if (price > 0 && price < 1000) {
      const ok = window.confirm(`ราคาขายที่บันทึกไว้คือ ฿${price} ซึ่งดูน้อยผิดปกติ — ถ้าตั้งใจพิมพ์ว่า "${price} ล้าน" ให้กดยกเลิก แล้วไปแก้ราคาขายเป็น ${(price * 1_000_000).toLocaleString("th-TH")} ก่อน\n\nยืนยันสร้างตารางด้วยยอด ฿${price} หรือไม่?`);
      if (!ok) return;
    }
    const rows = defaultInstallments(price, lead.booking_deposit).map(r => ({ ...r, lead_id: lead.id, house_id: null, status: 'pending' as const }));
    const { error, data } = await supabase.from("customer_installments").insert(rows).select();
    if (error) { setToast({ msg: thaiDbError(error, "สร้างตารางชำระเงิน"), type: "error" }); return; }
    setCustInsts((data ?? []) as CustomerInstallment[]);
    setToast({ msg: price > 0 ? "สร้างตารางชำระเงินลูกค้าแล้ว — แก้ยอดรายงวดได้ถ้าตกลงกับลูกค้าต่างจากนี้" : "สร้างตารางเปล่าแล้ว (ยังไม่มีราคาขาย) — พิมพ์ยอดรายงวดได้เลย", type: "success" });
  };

  /** แก้ยอด/วันครบกำหนดของงวดที่ยังไม่ได้รับชำระ
   *  งวดที่รับเงินแล้วแก้ไม่ได้ เพราะลงบัญชีและ GL ไปแล้ว แก้ย้อนหลังจะทำให้บัญชีไม่ตรง */
  const saveCustInst = async (inst: CustomerInstallment) => {
    const draft = instEdit[inst.id];
    if (!draft) return;
    const amt = draft.amount.trim() === "" ? inst.amount : parseAmountOrZero(draft.amount);
    if (amt === null || !Number.isFinite(amt) || amt < 0) {
      setToast({ msg: "ยอดเงินไม่ถูกต้อง — กรอกเป็นตัวเลขบาท เช่น 250000", type: "error" });
      return;
    }
    const due = draft.due.trim() === "" ? null : normalizeDateInput(draft.due);
    const { error } = await supabase.from("customer_installments")
      .update({ amount: amt, due_date: due }).eq("id", inst.id).in("status", ["pending", "overdue"]);
    if (error) { setToast({ msg: thaiDbError(error, "บันทึกยอดงวด"), type: "error" }); return; }
    await supabase.from("audit_log").insert({
      module: "crm", action: "installment_edit", record_id: inst.lead_id,
      description: `แก้ ${inst.name} ของ ${selectedLead?.customer_name ?? ""}${selectedLead?.plot_number ? ` (แปลง ${selectedLead.plot_number})` : ""}: ฿${Number(inst.amount).toLocaleString("th-TH")} → ฿${amt.toLocaleString("th-TH")}${due ? ` · ครบกำหนด ${due}` : ""}`,
      performed_by: user?.full_name ?? user?.email ?? null, performed_by_role: user?.role ?? null, performed_by_dept: user?.department ?? null,
    });
    setCustInsts(prev => prev.map(i => i.id === inst.id ? { ...i, amount: amt, due_date: due } : i));
    setInstEdit(prev => { const next = { ...prev }; delete next[inst.id]; return next; });
    setToast({ msg: `บันทึก ${inst.name} แล้ว`, type: "success" });
  };

  /** ลบตารางทิ้งแล้วสร้างใหม่ — ใช้เมื่อตารางเดิมคำนวณจากราคาที่ผิด
   *  ทำได้เฉพาะตอนที่ยังไม่มีงวดไหนรับชำระ (ถ้ารับแล้วต้องให้ฝ่ายการเงินแก้ไข) */
  const rebuildCustInsts = async (lead: Lead) => {
    if (custInsts.some(i => i.status === "paid")) {
      setToast({ msg: "มีงวดที่รับชำระแล้ว — สร้างตารางใหม่ไม่ได้ ให้แก้ยอดเป็นรายงวดแทน", type: "error" });
      return;
    }
    const total = custInsts.reduce((a, i) => a + (Number(i.amount) || 0), 0);
    if (!window.confirm(`ลบตารางเดิม (${custInsts.length} งวด รวม ฿${total.toLocaleString("th-TH")}) แล้วสร้างใหม่จากราคาขายปัจจุบัน?`)) return;
    const { error } = await supabase.from("customer_installments").delete().eq("lead_id", lead.id).neq("status", "paid");
    if (error) { setToast({ msg: thaiDbError(error, "ลบตารางเดิม"), type: "error" }); return; }
    await supabase.from("audit_log").insert({
      module: "crm", action: "installment_rebuild", record_id: lead.id,
      description: `สร้างตารางชำระเงินใหม่ของ ${lead.customer_name}${lead.plot_number ? ` (แปลง ${lead.plot_number})` : ""} — ของเดิม ${custInsts.length} งวด รวม ฿${total.toLocaleString("th-TH")}`,
      performed_by: user?.full_name ?? user?.email ?? null, performed_by_role: user?.role ?? null, performed_by_dept: user?.department ?? null,
    });
    setCustInsts([]);
    setInstEdit({});
    setToast({ msg: "ลบตารางเดิมแล้ว — กด 'สร้างตาราง' เพื่อสร้างใหม่", type: "success" });
  };

  /** v8.29 — ฝ่ายขาย "แจ้งรับเงิน + แนบสลิป" เท่านั้น (Maker) แล้วผู้ตรวจเงินเข้า (CEO) ยืนยันในหน้าอนุมัติ (Checker)
   *  เดิมฝ่ายขายกดยืนยันชำระเองได้ทันที และ JV ลงไม่ผ่านแบบเงียบเพราะ jv_entries เขียนได้เฉพาะฝ่ายการเงิน
   *  การเปลี่ยนเป็น "paid" + ลงรายการเงิน + ลง JV ทำที่ /api/payments/verify เท่านั้น (DB trigger บังคับ) */
  const reportCustInstPaid = async (inst: CustomerInstallment) => {
    const ref = (payRef[inst.id]?.ref ?? "").trim();
    const date = payRef[inst.id]?.date ?? "";
    const slip = paySlip[inst.id];
    if (!date) { setToast({ msg: "ใส่วันที่ลูกค้าโอนก่อน", type: "error" }); return; }
    if (!slip) { setToast({ msg: "แนบสลิปโอนเงินก่อนแจ้งรับเงิน", type: "error" }); return; }
    if (!(Number(inst.amount) > 0)) { setToast({ msg: "งวดนี้ยังไม่มียอดเงิน — กรอกยอดแล้วกด 'บันทึกยอด' ก่อน", type: "error" }); return; }
    const bad = checkUploadFile(slip);
    if (bad) { setToast({ msg: bad, type: "error" }); return; }
    if (reportingId) return;
    setReportingId(inst.id);
    try {
      const file = await compressImage(slip);
      const ext = file.name.split(".").pop() ?? "jpg";
      const path = `entity-docs/installment/${inst.id}/slip-${Date.now()}.${ext}`;
      const { error: upErr } = await supabase.storage.from("document-attachments").upload(path, file, { upsert: true });
      if (upErr) { setToast({ msg: thaiDbError(upErr, "แนบสลิป"), type: "error" }); return; }
      const { data: { publicUrl } } = supabase.storage.from("document-attachments").getPublicUrl(path);
      const byName = user?.full_name ?? user?.email ?? "ฝ่ายขาย";
      // กันกดซ้ำ: เปลี่ยนได้เฉพาะงวดที่ยังรอรับเงิน
      const { data: claimed, error } = await supabase.from("customer_installments")
        .update({
          status: "pending_verify", transfer_ref: ref || null, transfer_date: date, slip_url: publicUrl,
          reported_by: byName, reported_by_user_id: user?.id ?? null, reported_at: new Date().toISOString(),
        })
        .eq("id", inst.id).in("status", ["pending", "overdue"]).select("id");
      if (error) { setToast({ msg: thaiDbError(error, "แจ้งรับเงิน"), type: "error" }); return; }
      if (!claimed || claimed.length === 0) {
        setToast({ msg: `${inst.name} ถูกแจ้งรับเงินหรือยืนยันไปแล้ว — โหลดหน้าใหม่เพื่อดูสถานะล่าสุด`, type: "error" });
        return;
      }
      const custName = selectedLead?.customer_name ?? "";
      const plot = selectedLead?.plot_number;
      const amt = Number(inst.amount) || 0;
      const docNum = await generateDocNumber("RCV");
      const { error: logErr } = await supabase.from("approval_logs").insert({
        workflow_type: PAYMENT_RECEIPT_WORKFLOW,
        source_doc_index: `${docNum} | รับเงิน ${inst.name} — ${custName}${plot ? ` (แปลง ${plot})` : ""}${ref ? ` อ้างอิง ${ref}` : ""} | โดย ${byName}`,
        submitted_by_user_id: user?.id ?? null,
        source_record_id: inst.id,
        current_approver_role: "ceo",
        action_taken: "Pending",
        amount: amt,
        sla_due_at: calcSlaDueAt(PAYMENT_RECEIPT_WORKFLOW),
        assigned_to_name: "ผู้ตรวจเงินเข้า (CEO)",
        project_id: PROJECT_ID,
      });
      if (logErr) {
        // ส่งเรื่องตรวจไม่สำเร็จ → คืนสถานะงวด กันงวดค้าง "รอตรวจ" ที่ไม่มีใครเห็น
        await supabase.from("customer_installments")
          .update({ status: "pending", slip_url: null, reported_by: null, reported_by_user_id: null, reported_at: null })
          .eq("id", inst.id).eq("status", "pending_verify");
        setToast({ msg: thaiDbError(logErr, "ส่งเรื่องให้ผู้ตรวจเงินเข้า"), type: "error" });
        return;
      }
      await createNotification({
        type: "approval", title: `รอตรวจเงินเข้า — ${inst.name}${custName ? ` · ${custName}` : ""}`,
        message: `${docNum} · ฿${amt.toLocaleString("th-TH")}${plot ? ` · แปลง ${plot}` : ""} · โอน ${date}${ref ? ` · อ้างอิง ${ref}` : ""} · แจ้งโดย ${byName}`,
        from_dept: "ฝ่ายขาย", to_dept: "ผู้บริหาร", link: "/approvals", record_id: inst.lead_id,
      });
      setCustInsts(prev => prev.map(i => i.id === inst.id ? { ...i, status: "pending_verify" } : i));
      setPayRef(prev => { const next = { ...prev }; delete next[inst.id]; return next; });
      setPaySlip(prev => { const next = { ...prev }; delete next[inst.id]; return next; });
      setToast({ msg: `${inst.name} — ส่งให้ผู้ตรวจเงินเข้าแล้ว รอยืนยัน`, type: "success" });
    } finally {
      setReportingId(null);
    }
  };

  const STATUS_TH: Record<string, string> = {
    "New Lead": "ลูกค้าใหม่", Contacted: "ติดต่อแล้ว", "Site Visit": "เยี่ยมชมโครงการ",
    Booking: "จอง", Contract: "ทำสัญญา", "Loan Approved": "อนุมัติสินเชื่อ", Transfer: "โอนแล้ว", "Closed Deal": "โอนแล้ว",
    "Not Interested": "ไม่สนใจแล้ว", Unreachable: "ติดต่อไม่ได้",
  };

  const handleSave = async () => {
    if (!form.customer_name) return;
    if (savingRef.current) return;   // กดซ้ำระหว่างที่ครั้งแรกยังไม่จบ
    // บังคับตั้งวันนัดติดตาม (ยกเว้นปิดการขายแล้ว) — เดิมพบว่าลูกค้าใหม่แทบไม่เคยถูกตั้งวันติดตามเลย
    if (form.status !== "Closed Deal" && !isClosedLost(form.status) && !form.next_follow_up_date) {
      setToast({ msg: "กรุณาระบุวันนัดติดตามครั้งถัดไป — กันลูกค้าหลุดมือ", type: "error" });
      return;
    }
    // เลือกช่องทางแชตไว้แล้วต้องบอกด้วยว่าทักที่ไหน ไม่งั้นคิวติดตามรู้แค่ว่า "ไม่ใช่โทรศัพท์" แต่ไปต่อไม่ได้
    // (Pom อนุมัติ 19 ต.ค. 69 · ก่อนหน้านี้ลูกค้า 167 รายมีช่องทางแต่ไม่มีชื่อผู้ติดต่อสักราย)
    if (form.contact_channel && !["phone", "walk_in"].includes(form.contact_channel) && !form.contact_handle.trim()) {
      const ch = CONTACT_CHANNELS.find(c => c.value === form.contact_channel);
      setToast({ msg: `เลือกช่องทาง "${ch?.label ?? form.contact_channel}" แล้ว ต้องกรอก "ชื่อ/ไอดีในช่องทางนั้น" ด้วย — ไม่งั้นไม่มีใครรู้ว่าต้องทักที่ไหน`, type: "error" });
      return;
    }
    // บังคับเลือกช่องทางที่มา — เดิม default เป็น Facebook เงียบๆ ทำให้ข้อมูลช่องทางเพี้ยน (ส.ค. 69: Facebook 85% วอล์กอิน 0%)
    if (!form.source) {
      setToast({ msg: "กรุณาเลือกช่องทางที่มาของลูกค้า — ข้อมูลสำคัญสำหรับวิเคราะห์การตลาด", type: "error" });
      return;
    }
    // เงินจองต้องเป็นยอดที่รับจริง — ตอนขยับเข้าสถานะที่มีเงินเข้าแล้ว ต้องกรอกเอง ห้ามปล่อยว่าง
    // (Pom สั่ง 9 พ.ย. 69 ให้พนักงานใส่ตัวเลขจำนวนเงินเอง · ระบบเลิกใส่ค่าตั้งต้นให้แล้ว)
    if (SALE_STAGES.has(form.status) && form.status !== editingLead?.status
        && parseAmount(form.booking_deposit) == null) {
      setToast({ msg: "กรุณากรอก \u201cเงินจอง\u201d เป็นยอดที่รับจริงจากลูกค้า — ระบบไม่ใส่ตัวเลขให้แล้ว ถ้ายังไม่ได้รับเงินจอง ให้ใส่ 0", type: "error" });
      return;
    }
    if (editingLead?.status === "Closed Deal" && !(user?.isManager) && !editUnlocked(editingLead) && !editingReq) {
      setToast({ msg: "ลูกค้าที่โอนแล้ว แก้ไขได้เฉพาะฝ่ายบริหาร — ถ้าต้องแก้ ให้เปิดรายละเอียดลูกค้าแล้วกด \u201cขอแก้ไขข้อมูลลูกค้ารายนี้\u201d", type: "error" });
      return;
    }
    // v8.12: แก้ผ่าน "คำขอแก้ไขข้อมูล" ที่ผู้บริหารอนุมัติ — เทียบกับค่าตอนเปิดฟอร์มว่าแก้ช่องไหนบ้าง
    // ลูกค้าที่ล็อกอยู่ (โอนแล้ว) บันทึกได้เฉพาะช่องในส่วนที่อนุมัติ และเขียนลงฐานข้อมูลเฉพาะช่องที่แก้จริง
    let reqChanged: string[] = [];
    let reqScoped = false;
    if (editingLead && editingReq) {
      let initial: Record<string, unknown> = {};
      try { initial = JSON.parse(formSnapshotRef.current || "{}"); } catch { /* ไม่มีค่าตั้งต้น */ }
      reqChanged = (Object.keys(form) as (keyof typeof form)[])
        .filter((k) => String(form[k] ?? "") !== String(initial[k] ?? ""))
        .map(String);
      reqScoped = editingLead.status === "Closed Deal" && !editUnlocked(editingLead);
      if (reqScoped) {
        const allowed = new Set(fieldsOf(editingReq.allowed_groups));
        const blocked = reqChanged.filter((k) => !allowed.has(k) && k !== "reported_by" && k !== "reported_at");
        if (blocked.length > 0) {
          setToast({ msg: `ช่องเหล่านี้ไม่อยู่ในส่วนที่ผู้บริหารอนุมัติให้แก้: ${blocked.map(fieldLabel).join(", ")} — คืนค่าเดิมก่อนบันทึก หรือยื่นคำขอใหม่`, type: "error" });
          return;
        }
        if (reqChanged.length === 0) { setToast({ msg: "ยังไม่มีข้อมูลที่เปลี่ยน", type: "error" }); return; }
      }
    }
    // Group C: ปิดการขายต้องผ่านการอนุมัติ — ห้ามปิดผ่านฟอร์มแก้ไขโดยตรง
    if (editingLead && form.status === "Closed Deal" && editingLead.status !== "Closed Deal") {
      setToast({ msg: "การปิดการขายต้องส่งอนุมัติ — ใช้ปุ่มเปลี่ยนสถานะเป็น 'โอนแล้ว' ในหน้ารายละเอียดลูกค้า", type: "error" });
      return;
    }
    // กัน "lost update" — ค่าในฟอร์มถูกถ่ายไว้ตอนเปิดฟอร์ม ถ้าสถานะถูกเปลี่ยนจากทางอื่น
    // ระหว่างที่ฟอร์มเปิดอยู่ การกดบันทึกเดิมจะย้อนสถานะกลับเงียบ ๆ
    // (เกิดจริง 23 ต.ค. 69: CRM-0400 ฟ้าเปลี่ยนเป็น "ไม่สนใจแล้ว" แล้วถูกทับกลับใน 29 วินาที)
    savingRef.current = true;   // ยกธงก่อน await แรก ไม่ใช่ตอน setSaving(true) ซึ่งอยู่หลัง await
    if (editingLead) {
      const { data: fresh } = await supabase.from("leads").select("status").eq("id", editingLead.id).maybeSingle();
      const liveStatus = (fresh as { status?: string } | null)?.status;
      if (liveStatus && liveStatus !== editingLead.status && liveStatus !== form.status) {
        const ok = window.confirm(
          `สถานะของลูกค้ารายนี้ถูกเปลี่ยนเป็น "${STATUS_TH[liveStatus] ?? liveStatus}" ไปแล้ว ` +
          `หลังจากที่เปิดฟอร์มนี้\n\nถ้ากดตกลง สถานะจะถูกเขียนทับกลับเป็น "${STATUS_TH[form.status] ?? form.status}"\n` +
          `ถ้าไม่ต้องการทับ ให้กดยกเลิก ปิดฟอร์มแล้วเปิดใหม่`
        );
        if (!ok) { stopSaving(); return; }
      }
    }
    setSaving(true);
    const today = thaiDateStr();
    const byName = user?.full_name ?? user?.email ?? "ทีมขาย";
    const plotNum = form.plot_number ? Number(form.plot_number) : null;
    const statusDates: Record<string, unknown> = {};
    // วันจอง/วันโอนของการขายเก่าที่กรอกย้อนหลัง
    // ปกติระบบเขียน 2 ช่องนี้ให้เองตอนสถานะเปลี่ยนผ่าน และใส่เป็น "วันนี้"
    // การขายเก่าที่นำเข้ามาจึงไม่มีค่า และไม่เคยมีช่องให้ใครกรอกย้อนหลังเลย (เจอ 23 ต.ค. 69)
    // v8.06 (Pom อนุมัติ 8 พ.ย. 69): เดิมเปิดให้ผู้บริหารเท่านั้น ทำให้งานที่สั่งฝ่ายขาย
    // "กรอกวันจอง/วันโอนให้ครบ" ทำไม่ได้จริง — ฝ่ายขายไม่เห็นช่องเลย (แปลง 13 · 14 ค้างเพราะเหตุนี้)
    // ตอนนี้การปลดล็อกรายคนที่ผู้บริหารกดให้ (มีวันหมดอายุกำกับ + ลง audit_log ทุกครั้งที่แก้)
    // เปิดสิทธิ์กรอก 2 ช่องนี้ด้วย
    const backfillDates: Record<string, unknown> = {};
    if (canBackfillDates && editingLead) {
      const bd = normalizeDateInput(form.booking_date);
      const td = normalizeDateInput(form.transfer_date);
      if (bd !== (editingLead.booking_date ?? null)) backfillDates.booking_date = bd;
      if (td !== (editingLead.transfer_date ?? null)) backfillDates.transfer_date = td;
    }
    // v8.30: ใช้วันที่กรอกในฟอร์มก่อน (เดิมถูกทับด้วยค่าเก่า/วันนี้) · วันนี้ที่ใส่แทนต้องแจ้งให้เห็น
    //        "Closed Deal" ไม่ใส่วันโอนแทนแล้ว — ปิดการขายต้องมีวันโอนจริง
    let autoFilledToday = false;
    if (editingLead && form.status !== editingLead.status) {
      if (form.status === "Booking") { statusDates.booking_date = editingLead.booking_date ?? today; statusDates.booking_by = byName; if (!editingLead.booking_date && !backfillDates.booking_date) autoFilledToday = true; }
      if (form.status === "Closed Deal") { const td = normalizeDateInput(form.transfer_date) ?? editingLead.transfer_date ?? null; if (td) statusDates.transfer_date = td; statusDates.transfer_by = byName; }
      if (form.status === "Contract") { const cd = normalizeDateInput(form.contract_signed_date) ?? editingLead.contract_signed_date ?? null; statusDates.contract_signed_date = cd ?? today; if (!cd) autoFilledToday = true; }
      if (form.status === "Loan Approved") { const ld = normalizeDateInput(form.loan_approved_date) ?? editingLead.loan_approved_date ?? null; statusDates.loan_approved_date = ld ?? today; if (!ld) autoFilledToday = true; }
    }
    const addrParts = [form.addr_detail, form.addr_tambon && `ต.${form.addr_tambon}`, form.addr_amphoe && `อ.${form.addr_amphoe}`, form.addr_province && `จ.${form.addr_province}`, form.addr_zipcode].filter(Boolean).join(" ").trim();
    const addrFields = {
      contact_address: addrParts || form.contact_address || null,
      addr_detail: form.addr_detail || null,
      addr_province: form.addr_province || null,
      addr_amphoe: form.addr_amphoe || null,
      addr_tambon: form.addr_tambon || null,
      addr_zipcode: form.addr_zipcode || null,
    };
    if (editingLead) {
      const prevLoanDate = editingLead.loan_approved_date;
      let loanCelebrated = false;
      const fullPatch: Record<string, unknown> = { customer_name: form.customer_name, assigned_to: form.assigned_to.trim() || null, phone: normalizePhoneInput(form.phone), email: form.email || null, contact_channel: form.contact_channel || null, contact_handle: form.contact_handle.trim() || null, budget: parseAmountOrZero(form.budget) ?? 0, source: form.source, status: form.status, ai_score: computeAiScore(form.status, parseAmountOrZero(form.budget) ?? 0, !!form.next_follow_up_date), notes: form.notes, plot_number: plotNum, next_follow_up_date: normalizeDateInput(form.next_follow_up_date), financing_type: form.financing_type || null, urgency: form.urgency || null, delivery_date: normalizeDateInput(form.delivery_date), transfer_appointment_date: normalizeDateInput(form.transfer_appointment_date), contract_price: parseAmount(form.contract_price), booking_deposit: parseAmount(form.booking_deposit), contract_signed_date: normalizeDateInput(form.contract_signed_date), loan_approved_date: normalizeDateInput(form.loan_approved_date), ...addrFields, marital_status: form.marital_status || null, age_range: form.age_range || null, occupation: form.occupation || null, current_residence: form.current_residence || null, product_interest: form.product_interest || null, room_requirement: form.room_requirement || null, visit_reason: form.visit_reason || null, competitor_projects: form.competitor_projects || null, budget_range: form.budget_range || null, monthly_payment_range: form.monthly_payment_range || null, probability: form.probability || null, visit_date: normalizeDateInput(form.visit_date), visit_time: form.visit_time || null, reported_by: form.reported_by || (user?.full_name ?? user?.email) || null, reported_at: form.reported_at ? new Date(form.reported_at).toISOString() : new Date().toISOString(), ...statusDates, ...backfillDates, updated_at: new Date().toISOString() };
      // แก้ผ่านคำขอบนลูกค้าที่ล็อกอยู่ -> เขียนเฉพาะช่องที่แก้จริง (ที่อยู่รวมคำนวณใหม่เมื่อแก้ช่องที่อยู่) — v8.12
      const leadPatch: Record<string, unknown> = reqScoped
        ? Object.fromEntries(Object.entries(fullPatch).filter(([k]) => k === "updated_at" || reqChanged.includes(k)
            || (k === "contact_address" && reqChanged.some((c) => c.startsWith("addr_")))))
        : fullPatch;
      const { error: updateErr } = await supabase.from("leads").update(leadPatch).eq("id", editingLead.id);
      if (updateErr) {
        stopSaving();
        // TC-06: DB unique index กันจองซ้ำ (race) — แปลผล error 23505 เป็นข้อความที่เข้าใจง่าย
        const dup = updateErr.code === "23505" || /uq_leads_active_plot|duplicate key/i.test(updateErr.message);
        setToast({ msg: dup ? `แปลง ${plotNum ?? editingLead.plot_number} ถูกจอง/ทำสัญญาโดยลูกค้ารายอื่นแล้ว — จองซ้ำไม่ได้` : "บันทึกไม่สำเร็จ: " + updateErr.message, type: "error" });
        return;
      }
      // ลูกค้าที่โอนแล้วถูกแก้โดยฝ่ายขายผ่านการปลดล็อก -> ลงร่องรอยไว้ให้ตรวจย้อนได้
      if (editingReq && reqChanged.length > 0) {
        await logTransferredLeadAudit(
          "edit_via_request",
          `แก้ไขผ่านคำขอ ${editingReq.id.slice(0, 8)} (ส่วน: ${groupLabels(editingReq.allowed_groups)} · ถึง ${thaiDateTimeLabel(editingReq.edit_until)}) · ช่อง: ${reqChanged.filter((k) => k !== "reported_by" && k !== "reported_at").map(fieldLabel).join(", ")}`,
          editingLead.id,
          user,
        );
      }
      if (editingLead.status === "Closed Deal" && !(user?.isManager) && editUnlocked(editingLead)) {
        await logTransferredLeadAudit(
          "edit_after_transfer",
          `แก้ไขลูกค้าที่โอนแล้ว ${editingLead.customer_name}${editingLead.plot_number ? ` (แปลง ${editingLead.plot_number})` : ""} ผ่านการปลดล็อกถึง ${editingLead.edit_unlocked_until}${editingLead.edit_unlock_by ? ` โดย ${editingLead.edit_unlock_by}` : ""}`,
          editingLead.id,
          user,
        );
      }
      if (form.status !== editingLead.status) {
        const effectivePlot = plotNum ?? editingLead.plot_number;
        if (effectivePlot) {
          // ทุกสถานะตั้งแต่ "จอง" ขึ้นไปต้องกันแปลงไว้ ไม่ใช่เฉพาะตอนเลือก "จอง"
          // (21 ต.ค. 69 เจอจริง: CRM-0410 แก้เป็น "ทำสัญญา" แล้วแปลง 5 ยังขึ้นว่าว่างขายได้)
          // "ปิดการขาย" ไม่รวมตรงนี้ เพราะมีขั้นตอนโอนกรรมสิทธิ์ตั้งค่าเป็น sold ให้อยู่แล้ว
          if (BOOKING_STATUSES.includes(form.status) && form.status !== "Closed Deal") {
            const { data: existingBook } = await supabase.from("leads").select("id,customer_name").eq("project_id", PROJECT_ID).eq("plot_number", effectivePlot).in("status", ["Booking", "Contract", "Loan Approved", "Closed Deal"]).neq("id", editingLead.id).maybeSingle();
            if (existingBook) { stopSaving(); setToast({ msg: `แปลง ${effectivePlot} ถูกจองโดย ${existingBook.customer_name} แล้ว ไม่สามารถจองซ้ำได้`, type: "error" }); return; }
            await supabase.from("houses").update({
              status: "reserved", sale_status_at: thaiDateStr(),
              sale_status_by: user?.full_name ?? user?.email ?? null,
              sale_status_note: `กันแปลงไว้ — ${form.customer_name} (${STATUS_TH[form.status] ?? form.status})`,
            }).eq("project_id", PROJECT_ID).eq("plot_number", effectivePlot);
            // แยกให้ชัด 2 ตัวเลข: "ราคาขายที่ตกลง" = มูลค่าดีล (ใช้ฉลอง/รายงานยอดขาย)
            //                      "เงินจอง" = เงินที่ลูกค้าจ่ายจริงวันจอง = 1% ของราคาขาย (ใช้ในใบขออนุมัติเงินจอง)
            const bookAmount = parseAmount(form.contract_price) ?? parseAmount(form.budget);
            const depositAmount = bookingDepositOf(parseAmount(form.booking_deposit));
            celebrate({ event: "booking", customerName: form.customer_name, plotNumber: effectivePlot, amount: bookAmount, salesPerson: byName });
            const docNum = await generateDocNumber("BOOK");
            await supabase.from("approval_logs").insert({
              workflow_type: "Booking_Deposit",
              source_doc_index: `${docNum} | จองแปลง ${effectivePlot} — ${form.customer_name} | โดย ${user?.full_name ?? user?.email ?? "Unknown"}`,
              submitted_by_user_id: user?.id ?? null,
              source_record_id: editingLead.id,
              current_approver_role: "manager",
              action_taken: "Pending",
              amount: depositAmount,
              sla_due_at: calcSlaDueAt("Booking_Deposit"),
              assigned_to_name: "ผู้จัดการ",
            });
            await submitApprovalQueue({ workflowType: "Booking_Deposit", sourceRecordId: editingLead.id, docIndex: docNum, title: `อนุมัติเงินจอง: ${form.customer_name}`, amount: depositAmount, actorName: byName, actorRole: "sales" });
            await createNotification({ type: "approval", title: `รออนุมัติเงินจอง — ${form.customer_name}`, message: `${docNum} · แปลง ${effectivePlot}${depositAmount ? ` · เงินจอง ฿${depositAmount.toLocaleString("th-TH")}` : ""}${bookAmount ? ` (ราคาขาย ฿${bookAmount.toLocaleString("th-TH")})` : ""}`, from_dept: "ฝ่ายขาย", to_dept: "ผู้บริหาร", record_id: editingLead.id });
            // แจ้งพนักงานที่มีลูกค้าสนใจแปลงนี้อยู่ ให้กลับไปเสนอแปลงอื่น (กันลูกค้าลอยหาย)
            await alertOthersInterestedInPlot({ plotNumber: effectivePlot, bookedLeadId: editingLead.id, bookedCustomerName: form.customer_name, byName }).catch(() => {});
          } else if (BOOKING_STATUSES.includes(editingLead.status as LeadStatus) && editingLead.status !== "Closed Deal" && !BOOKING_STATUSES.includes(form.status)) {
            // v8.30: คืนแปลงทุกกรณีที่ออกจากสถานะกันแปลง (เดิมเฉพาะ "จอง" — ทำสัญญา/อนุมัติสินเชื่อที่ยกเลิกแล้วแปลงค้าง reserved)
            await supabase.from("houses").update({
              status: "available", sale_status_at: thaiDateStr(),
              sale_status_by: user?.full_name ?? user?.email ?? null,
              sale_status_note: `คืนแปลงเป็นว่าง — ${form.customer_name} เปลี่ยนสถานะเป็น ${form.status}`,
            }).eq("project_id", PROJECT_ID).eq("plot_number", effectivePlot);
          }
        }
        const amt = parseAmount(form.contract_price) ?? parseAmount(form.budget);
        const cInfo = [plotNum ? `แปลง ${plotNum}` : "", amt ? `฿${Number(amt).toLocaleString("th-TH")}` : "", `โดย ${byName}`].filter(Boolean).join(" · ");
        const mTitle: Record<string, string> = {
          Booking: `🎉 จองสำเร็จ! — ${form.customer_name}`,
          Contract: `📝 ทำสัญญาสำเร็จ! — ${form.customer_name}`,
          "Loan Approved": `🏦 อนุมัติสินเชื่อแล้ว! — ${form.customer_name}`,
          "Closed Deal": `🏆 โอนกรรมสิทธิ์สำเร็จ! — ${form.customer_name}`,
        };
        if (mTitle[form.status]) {
          await notifyMilestone({ title: mTitle[form.status], message: cInfo, record_id: editingLead.id });
        } else {
          await createNotification({ type: "info", title: `${form.customer_name} — ${STATUS_TH[form.status] ?? form.status}`, message: `เปลี่ยนสถานะจาก "${STATUS_TH[editingLead.status] ?? editingLead.status}" โดย ${byName}`, from_dept: "ฝ่ายขาย", to_dept: "ฝ่ายขาย", record_id: editingLead.id });
        }
        if (form.status === "Contract") {
          celebrate({ event: "contract", customerName: form.customer_name, plotNumber: plotNum, amount: parseAmount(form.budget), salesPerson: byName });
        }
        if (form.status === "Loan Approved") {
          celebrate({ event: "loan", customerName: form.customer_name, plotNumber: plotNum, amount: parseAmount(form.contract_price) ?? parseAmount(form.budget), salesPerson: byName });
          loanCelebrated = true;
        }
        if (form.status === "Closed Deal") {
          celebrate({ event: "transfer", customerName: form.customer_name, plotNumber: plotNum, amount: parseAmount(form.contract_price) ?? parseAmount(form.budget), salesPerson: byName });
          await recordTransfer(plotNum, form.customer_name, parseAmount(form.contract_price) ?? parseAmount(form.budget), normalizeDateInput(form.transfer_date) || null, normalizeDateInput(form.contract_signed_date) || null);
          await closeWorkQueue(editingLead.id, "sales_ai", byName); // ปิดงานติดตามค้างเมื่อปิดดีล (กัน orphan)
        }
      }
      // Notify + celebrate when loan is newly approved via the date field (สถานะ "อนุมัติสินเชื่อ" จัดการแยกด้านบนแล้ว)
      if (form.loan_approved_date && !prevLoanDate && !loanCelebrated) {
        await notifyMilestone({
          title: `🏦 อนุมัติสินเชื่อแล้ว! — ${form.customer_name}`,
          message: [plotNum ? `แปลง ${plotNum}` : "", `อนุมัติ ${new Date(form.loan_approved_date).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" })}`, `โดย ${byName}`].filter(Boolean).join(" · "),
          record_id: editingLead.id,
        });
        celebrate({ event: "loan", customerName: form.customer_name, plotNumber: plotNum, amount: parseAmount(form.contract_price) ?? parseAmount(form.budget), salesPerson: byName });
        setToast({ msg: `🏦 บันทึกวันกู้ผ่านแล้ว — ${form.customer_name}`, type: "success" });
      }
    } else {
      const { error: insertErr } = await supabase.from("leads").insert({ customer_name: form.customer_name, phone: normalizePhoneInput(form.phone), email: form.email || null, contact_channel: form.contact_channel || null, contact_handle: form.contact_handle.trim() || null, budget: parseAmountOrZero(form.budget) ?? 0, source: form.source, status: form.status, notes: form.notes, plot_number: plotNum, project_id: PROJECT_ID, assigned_to: form.assigned_to.trim() || user?.full_name || user?.email || null, ai_score: computeAiScore(form.status, parseAmountOrZero(form.budget) ?? 0, !!form.next_follow_up_date), next_follow_up_date: normalizeDateInput(form.next_follow_up_date), financing_type: form.financing_type || null, urgency: form.urgency || null, delivery_date: normalizeDateInput(form.delivery_date), transfer_appointment_date: normalizeDateInput(form.transfer_appointment_date), contract_price: parseAmount(form.contract_price), booking_deposit: parseAmount(form.booking_deposit), contract_signed_date: normalizeDateInput(form.contract_signed_date), loan_approved_date: normalizeDateInput(form.loan_approved_date), ...addrFields, marital_status: form.marital_status || null, age_range: form.age_range || null, occupation: form.occupation || null, current_residence: form.current_residence || null, product_interest: form.product_interest || null, room_requirement: form.room_requirement || null, visit_reason: form.visit_reason || null, competitor_projects: form.competitor_projects || null, budget_range: form.budget_range || null, monthly_payment_range: form.monthly_payment_range || null, probability: form.probability || null, visit_date: normalizeDateInput(form.visit_date), visit_time: form.visit_time || null, reported_by: form.reported_by || (user?.full_name ?? user?.email) || null });
      if (insertErr) { stopSaving(); setToast({ msg: "บันทึกไม่สำเร็จ: " + insertErr.message, type: "error" }); return; }
      await createNotification({
        type: "info",
        title: `ลูกค้าใหม่ — ${form.customer_name}`,
        message: `${form.source} · งบ ฿${Number(form.budget || 0).toLocaleString()}`,
        from_dept: "ฝ่ายขาย",
        to_dept: "ฝ่ายขาย",
      });
    }
    stopSaving();
    setShowModal(false);
    setEditingLead(null);
    setForm(emptyForm);
    if (autoFilledToday) setToast({ msg: "ระบบใส่วันนี้ให้ — ถ้าไม่ใช่วันจริงแก้ในฟอร์ม", type: "info" });
    fetchLeads(dateStart, dateEnd, leadsLimit);
  };

  // A1+A3: เมื่อโอนกรรมสิทธิ์ — ตั้งบ้าน=sold + รับรู้รายได้ (ตรรกะเดียวกับตอนอนุมัติปิดการขาย)
  // v8.10: ไม่ลง "รายได้จากการขาย" ในสมุดรับ-จ่ายแล้ว (เงินลงครบตอนรับชำระแต่ละงวด ลงซ้ำ = รายรับเกินจริง)
  //        และใช้วันโอน/วันทำสัญญาที่กรอกไว้ ไม่ใช่วันที่กดปุ่ม
  // หมายเหตุ: ปัจจุบันการปิดการขายทุกทางต้องผ่าน "ขออนุมัติ" → finalizeSale() เป็นตัวทำงานจริง ฟังก์ชันนี้คงไว้กันพลาด
  const recordTransfer = async (plot: number | null, customerName: string, amount: number | null, transferDate?: string | null, contractDate?: string | null) => {
    const today = thaiDateStr();
    if (plot) await supabase.from("houses").update({
      status: "sold", sale_status_at: today,
      sale_status_by: user?.full_name ?? user?.email ?? null,
      sale_status_note: `โอนกรรมสิทธิ์แล้ว — ${customerName}`,
    }).eq("project_id", PROJECT_ID).eq("plot_number", plot);
    const td = transferDate || today;
    await recognizeTransferRevenue({ plot, customerName, amount, transferDate: td, contractDate: contractDate || td });
  };

  /** รวมใบซ้ำเข้าใบตัวจริง (v8.11 · Pom สั่ง 14 พ.ย. 69)
   *  - ผู้บริหาร: รวมทันที
   *  - พนักงาน: ส่ง "คำขอรวมใบซ้ำ" ให้ผู้บริหารอนุมัติก่อน (Maker-Checker) — อนุมัติแล้วระบบรวมให้
   *  ไม่ลบข้อมูล: ใบที่ไม่ใช้ถูกระบุว่าเป็น "ลูกค้าซ้ำ" พร้อมเหตุผล ตัดออกจากการนับยอด และแยกกลับได้ */
  const submitMerge = async (dupId: string, primaryId: string, reason = "") => {
    if (!user) return;
    const dup = allLeads.find((l) => l.id === dupId);
    const primary = allLeads.find((l) => l.id === primaryId);
    if (!dup || !primary) { setToast({ msg: "ไม่พบใบลูกค้า — ลองโหลดหน้าใหม่", type: "error" }); return; }
    if (dup.id === primary.id) { setToast({ msg: "เลือกใบเดียวกันทั้งสองฝั่ง — ต้องเป็นคนละใบ", type: "error" }); return; }
    if (primary.duplicate_of) { setToast({ msg: `${primary.lead_code} เองเป็นใบซ้ำของใบอื่นแล้ว — เลือกใบตัวจริงใหม่`, type: "error" }); return; }
    if (pendingMerges[dup.id]) { setToast({ msg: `${dup.lead_code} มีคำขอรวมรอผู้บริหารอนุมัติอยู่แล้ว`, type: "error" }); return; }
    const byName = user.full_name ?? user.email ?? "ไม่ระบุ";
    const why = reason.trim();

    if (user.isManager) {
      if (!window.confirm(
        `ยืนยันว่า ${dup.lead_code} (${dup.customer_name}) เป็นใบซ้ำของ ${primary.lead_code} (${primary.customer_name}) ใช่ไหม\n\n` +
        `ข้อมูลไม่ถูกลบ แต่ใบนี้จะถูกระบุว่าเป็น "ลูกค้าซ้ำ" และตัดออกจากการนับยอดและคิวติดตาม · แยกกลับได้ตลอด`
      )) return;
      setMerging(dupId);
      const r = await mergeLeads(supabase, {
        dupId, primaryId, byName, byRole: user.role ?? null, byDept: user.department ?? null,
        note: `ผู้บริหารยืนยัน: ${byName} (${thaiDateStr()})${why ? ` · เหตุผล: ${why}` : ""}`,
      });
      setMerging(null);
      if (!r.ok) { setToast({ msg: "รวมไม่สำเร็จ: " + r.reason, type: "error" }); return; }
      setToast({ msg: `รวมแล้ว — ${dup.lead_code} ไม่ถูกนับในยอดอีก`, type: "success" });
    } else {
      if (!window.confirm(
        `ขอรวม ${dup.lead_code} (${dup.customer_name})\nเข้าใบตัวจริง ${primary.lead_code} (${primary.customer_name})\n\n` +
        `คำขอจะส่งให้ผู้บริหารอนุมัติก่อน · อนุมัติแล้วใบ ${dup.lead_code} จะถูกระบุว่าเป็น "ลูกค้าซ้ำ" และไม่ถูกนับในยอด (ข้อมูลไม่ถูกลบ)\n\n` +
        `ถ้าใบที่จะรวมมีข้อมูลที่ต้องเก็บ (เบอร์ วันที่ ยอดเงิน) ให้กรอกลงใบตัวจริงก่อนส่งคำขอ`
      )) return;
      setMerging(dupId);
      const doc = buildMergeDocIndex(dup, primary, why, byName);
      const { error } = await supabase.from("approval_logs").insert({
        workflow_type: LEAD_MERGE_WORKFLOW,
        source_doc_index: doc,
        submitted_by_user_id: user.id ?? null,
        source_record_id: dup.id,
        current_approver_role: "manager",
        action_taken: "Pending",
        sla_due_at: calcSlaDueAt(LEAD_MERGE_WORKFLOW),
        assigned_to_name: "ผู้บริหาร",
      });
      if (error) { setMerging(null); setToast({ msg: thaiDbError(error, "ส่งคำขอรวมใบซ้ำ"), type: "error" }); return; }
      await submitApprovalQueue({
        workflowType: LEAD_MERGE_WORKFLOW, sourceRecordId: dup.id, docIndex: doc,
        title: `อนุมัติรวมลูกค้าซ้ำ: ${dup.lead_code} → ${primary.lead_code}`, amount: null, actorName: byName, actorRole: "sales",
      });
      await createNotification({
        type: "approval", title: `รออนุมัติรวมลูกค้าซ้ำ — ${dup.lead_code} → ${primary.lead_code}`,
        message: doc, from_dept: "ฝ่ายขาย", to_dept: "ผู้บริหาร", record_id: dup.id, link: "/approvals",
      });
      setMerging(null);
      setToast({ msg: `ส่งคำขอรวม ${dup.lead_code} → ${primary.lead_code} แล้ว — รอผู้บริหารอนุมัติ`, type: "success" });
    }
    fetchPendingMerges();
    fetchLeads(dateStart, dateEnd, leadsLimit);
  };

  /** แยกใบที่เคยรวมกลับออกมา — ใช้เมื่อรวมผิดคน */
  const handleUnmarkDuplicate = async (dupId: string) => {
    if (!user?.isManager) return;
    const dup = allLeads.find((l) => l.id === dupId);
    if (!dup) return;
    setMerging(dupId);
    const { error } = await supabase.from("leads").update({
      duplicate_of: null,
      merged_at: null,
      merged_by: null,
      merge_note: `แยกกลับโดย ${user.full_name ?? user.email} (${thaiDateStr()}) — เดิม: ${dup.merge_note ?? "-"}`,
      updated_at: new Date().toISOString(),
    }).eq("id", dupId);
    setMerging(null);
    if (error) { setToast({ msg: "แยกกลับไม่สำเร็จ: " + error.message, type: "error" }); return; }

    await logTransferredLeadAudit(
      "unmerge_duplicate",
      `แยกใบซ้ำกลับ: ${dup.lead_code} ${dup.customer_name} — กลับมานับในยอดตามปกติ`,
      dupId, user,
    );
    setToast({ msg: `แยกกลับแล้ว — ${dup.lead_code} กลับมานับในยอด`, type: "success" });
    fetchLeads(dateStart, dateEnd, leadsLimit);
  };

  const handleUpdateStatus = async (lead: Lead, newStatus: LeadStatus) => {
    // ลูกค้าที่โอนแล้ว: เปลี่ยนสถานะได้เฉพาะผู้บริหาร "หรือ" ช่วงที่ผู้บริหารเปิดหน้าต่างแก้ไขให้
    //
    // v8.08 (Pom สั่ง 10 พ.ย. 69 "เปิดระบบให้พนักงานแก้ไขข้อมูลได้ทุกส่วน 7 วัน แล้วปิดกลับเหมือนเดิม"):
    // เดิมการปลดล็อกครอบแค่ "กรอกข้อมูลที่ยังขาด" ไม่รวมการเปลี่ยนสถานะ ซึ่งกลายเป็นตัวขัด —
    // ลูกค้าคนเดียวมักมีหลายใบตามธรรมชาติของงาน (เยี่ยมชมออนไลน์ -> มาดูโครงการจริง)
    // และยอดเงินในแต่ละใบไม่เท่ากัน การจัดให้ถูกจึงต้องขยับสถานะของใบที่ไม่ใช่ใบจริงได้ด้วย
    //
    // ความเสี่ยงที่กันไว้: หน้าต่างมีวันหมดอายุกำกับ -> ปิดกลับเองไม่ต้องมีใครจำ ·
    // ทุกการเปลี่ยนสถานะหลังโอนถูกบันทึกร่องรอยแยก action ไว้ให้ตรวจย้อน ·
    // การรวมใบซ้ำยังเป็นอำนาจผู้บริหารเท่านั้น เพราะกระทบยอดขายที่รายงานโดยตรง
    const statusUnlocked = lead.status === "Closed Deal" && !user?.isManager && editUnlocked(lead);
    if (lead.status === "Closed Deal" && !(user?.isManager) && !editUnlocked(lead)) {
      setToast({ msg: "ลูกค้าที่โอนแล้ว เปลี่ยนสถานะได้เฉพาะฝ่ายบริหาร — ถ้าต้องจัดข้อมูลให้ถูก ให้แจ้งผู้บริหารเปิดสิทธิ์แก้ไขรายนี้ให้ก่อน", type: "error" });
      return;
    }
    // v8.30: "จอง" จากปุ่มลัดต้องผ่านฟอร์ม — กรอกเงินจองแล้วส่งอนุมัติ Booking_Deposit
    // (เดิมบันทึกตรง ข้ามใบขออนุมัติเงินจอง)
    if (newStatus === "Booking" && lead.status !== "Booking") {
      if (lead.status === "Closed Deal" && !(user?.isManager) && !editUnlocked(lead) && !activeReqFor(lead)) {
        openEdit(lead, { stopPropagation: () => {} } as React.MouseEvent); // แสดงข้อความล็อกของฟอร์มเอง
        return;
      }
      setSelectedLead(null);
      openEdit(lead, { stopPropagation: () => {} } as React.MouseEvent);
      setForm((f) => ({ ...f, status: "Booking" }));
      setToast({ msg: "กรอกเงินจองในฟอร์มเพื่อส่งอนุมัติ", type: "info" });
      return;
    }
    if (statusUnlocked && !window.confirm(
      `ลูกค้ารายนี้ขึ้นว่า "โอนแล้ว" อยู่\n\n` +
      `การย้ายสถานะไปเป็น "${STATUS_TH[newStatus] ?? newStatus}" จะทำให้ยอดโอนที่รายงานผู้บริหารเปลี่ยนไปด้วย\n` +
      `ทำได้เพราะผู้บริหารเปิดสิทธิ์ให้ถึง ${lead.edit_unlocked_until}\n\n` +
      `ยืนยันว่าใบนี้ไม่ใช่การขายจริงที่โอนไปแล้ว ใช่ไหม`
    )) return;
    if (statusUnlocked) {
      await logTransferredLeadAudit(
        "status_change_after_transfer",
        `ฝ่ายขายเปลี่ยนสถานะลูกค้าที่โอนแล้ว ${lead.customer_name}${lead.plot_number ? ` (แปลง ${lead.plot_number})` : ""} ` +
        `จาก "โอนแล้ว" เป็น "${STATUS_TH[newStatus] ?? newStatus}" ผ่านหน้าต่างแก้ไขที่เปิดถึง ${lead.edit_unlocked_until}` +
        `${lead.edit_unlock_by ? ` โดย ${lead.edit_unlock_by}` : ""} — กระทบยอดโอนที่รายงานผู้บริหาร`,
        lead.id, user,
      );
    }
    if (lead.plot_number && newStatus === "Booking") {
      const { data: existingBook } = await supabase.from("leads").select("id,customer_name").eq("project_id", PROJECT_ID).eq("plot_number", lead.plot_number).in("status", ["Booking", "Contract", "Loan Approved", "Closed Deal"]).neq("id", lead.id).maybeSingle();
      if (existingBook) { setToast({ msg: `แปลง ${lead.plot_number} ถูกจองโดย ${existingBook.customer_name} แล้ว`, type: "error" }); return; }
    }
    const today = thaiDateStr();
    const byName = user?.full_name ?? user?.email ?? "ทีมขาย";

    // Group C: ปิดการขายต้องผ่านการอนุมัติก่อน — ส่งคำขอ ไม่รับรู้รายได้/ไม่เลื่อนเป็น Closed Deal ทันที
    if (newStatus === "Closed Deal" && lead.status !== "Closed Deal") {
      // v8.30: ขอปิดการขายต้องมีราคาตามสัญญา + วันโอนจริง — ห้ามใช้งบประมาณ/วันนี้แทน
      if (!(Number(lead.contract_price ?? 0) > 0) || !lead.transfer_date) {
        setToast({ msg: "กรอกราคาตามสัญญาและวันโอนจริงก่อนขอปิดการขาย", type: "error" });
        return;
      }
      const amt = Number(lead.contract_price);
      const docNum = await generateDocNumber("CONTRACT");
      const { error: apErr } = await supabase.from("approval_logs").insert({
        workflow_type: "Contract_Approval",
        source_doc_index: `${docNum} | ปิดการขาย ${lead.customer_name}${lead.plot_number ? ` แปลง ${lead.plot_number}` : ""} | โดย ${byName}`,
        submitted_by_user_id: user?.id ?? null,
        source_record_id: lead.id,
        current_approver_role: "manager",
        action_taken: "Pending",
        amount: amt,
        sla_due_at: calcSlaDueAt("Contract_Approval"),
        assigned_to_name: "ผู้จัดการ",
      });
      if (apErr) { setToast({ msg: "ส่งอนุมัติไม่สำเร็จ: " + apErr.message, type: "error" }); return; }
      await submitApprovalQueue({ workflowType: "Contract_Approval", sourceRecordId: lead.id, docIndex: docNum, title: `อนุมัติปิดการขาย: ${lead.customer_name}`, amount: amt, actorName: byName, actorRole: "sales" });
      await createNotification({ type: "approval", title: `รออนุมัติปิดการขาย — ${lead.customer_name}`, message: `${docNum}${lead.plot_number ? ` · แปลง ${lead.plot_number}` : ""}${amt ? ` · ฿${Number(amt).toLocaleString("th-TH")}` : ""}`, from_dept: "ฝ่ายขาย", to_dept: "ผู้บริหาร", record_id: lead.id });
      setToast({ msg: "ส่งขออนุมัติปิดการขายแล้ว — รอผู้จัดการอนุมัติก่อนรับรู้รายได้", type: "success" });
      setSelectedLead(null);
      fetchLeads(dateStart, dateEnd, leadsLimit);
      return;
    }

    const upd: Record<string, unknown> = { status: newStatus, ai_score: computeAiScore(newStatus, lead.budget ?? 0, !!lead.next_follow_up_date), updated_at: new Date().toISOString() };
    // v8.30: วันที่ว่างยังใส่ "วันนี้" ให้ (รอเจ้าของตัดสินนโยบาย) แต่ต้องแจ้งให้เห็น ไม่ใส่เงียบ
    // "Closed Deal" ไม่ใส่วันโอนแทนแล้ว — การปิดการขายต้องมีวันโอนจริง (และไปไม่ถึงตรงนี้อยู่แล้ว)
    let autoFilledToday = false;
    if (newStatus === "Booking" && lead.status !== "Booking") { upd.booking_date = lead.booking_date ?? today; upd.booking_by = byName; if (!lead.booking_date) autoFilledToday = true; }
    if (newStatus === "Closed Deal" && lead.status !== "Closed Deal") { if (lead.transfer_date) upd.transfer_date = lead.transfer_date; upd.transfer_by = byName; }
    if (newStatus === "Contract" && lead.status !== "Contract") { upd.contract_signed_date = lead.contract_signed_date ?? today; if (!lead.contract_signed_date) autoFilledToday = true; }
    if (newStatus === "Loan Approved" && lead.status !== "Loan Approved") { upd.loan_approved_date = lead.loan_approved_date ?? today; if (!lead.loan_approved_date) autoFilledToday = true; }
    // v8.30: เดิมไม่ดู error — บันทึกพลาด (เช่น แปลงซ้ำ) แต่ยังกันแปลง/แจ้งสำเร็จ/ฉลองต่อ
    const { error: updErr } = await supabase.from("leads").update(upd).eq("id", lead.id);
    if (updErr) {
      const dup = updErr.code === "23505" || /uq_leads_active_plot|duplicate key/i.test(updErr.message);
      setToast({ msg: dup ? `แปลง ${lead.plot_number ?? ""} ถูกจอง/ทำสัญญาโดยลูกค้ารายอื่นแล้ว — จองซ้ำไม่ได้` : "เปลี่ยนสถานะไม่สำเร็จ: " + updErr.message, type: "error" });
      return;
    }
    if (autoFilledToday) setToast({ msg: "ระบบใส่วันนี้ให้ — ถ้าไม่ใช่วันจริงแก้ในฟอร์ม", type: "info" });
    if (lead.plot_number) {
      if (BOOKING_STATUSES.includes(newStatus) && newStatus !== "Closed Deal") {
        await supabase.from("houses").update({
          status: "reserved", sale_status_at: thaiDateStr(),
          sale_status_by: user?.full_name ?? user?.email ?? null,
          sale_status_note: `กันแปลงไว้ — ${lead.customer_name} (${STATUS_TH[newStatus] ?? newStatus})`,
        }).eq("project_id", PROJECT_ID).eq("plot_number", lead.plot_number);
      } else if (BOOKING_STATUSES.includes(lead.status as LeadStatus) && !BOOKING_STATUSES.includes(newStatus)) {
        await supabase.from("houses").update({
          status: "available", sale_status_at: thaiDateStr(),
          sale_status_by: user?.full_name ?? user?.email ?? null,
          sale_status_note: `คืนแปลงเป็นว่าง — ${lead.customer_name} เปลี่ยนสถานะเป็น ${newStatus}`,
        }).eq("project_id", PROJECT_ID).eq("plot_number", lead.plot_number);
      }
    }
    if (newStatus !== lead.status) {
      const amount = lead.contract_price ?? lead.budget ?? null;
      const info = [lead.plot_number ? `แปลง ${lead.plot_number}` : "", amount ? `฿${Number(amount).toLocaleString("th-TH")}` : "", `โดย ${byName}`].filter(Boolean).join(" · ");
      const mTitle: Record<string, string> = {
        Booking: `🎉 จองสำเร็จ! — ${lead.customer_name}`,
        Contract: `📝 ทำสัญญาสำเร็จ! — ${lead.customer_name}`,
        "Loan Approved": `🏦 อนุมัติสินเชื่อแล้ว! — ${lead.customer_name}`,
        "Closed Deal": `🏆 โอนกรรมสิทธิ์สำเร็จ! — ${lead.customer_name}`,
      };
      if (mTitle[newStatus]) {
        await notifyMilestone({ title: mTitle[newStatus], message: info, record_id: lead.id });
      } else {
        await createNotification({
          type: "info",
          title: `${lead.customer_name} — ${STATUS_TH[newStatus] ?? newStatus}`,
          message: `เปลี่ยนสถานะจาก "${STATUS_TH[lead.status] ?? lead.status}" โดย ${byName}`,
          from_dept: "ฝ่ายขาย",
          to_dept: "ฝ่ายขาย",
          record_id: lead.id,
        });
      }
      if (newStatus === "Booking") {
        celebrate({ event: "booking", customerName: lead.customer_name, plotNumber: lead.plot_number ?? null, amount: lead.contract_price ?? lead.budget ?? null, salesPerson: byName });
        if (lead.plot_number) {
          // แจ้งพนักงานที่มีลูกค้าสนใจแปลงนี้อยู่ ให้กลับไปเสนอแปลงอื่น (กันลูกค้าลอยหาย)
          await alertOthersInterestedInPlot({ plotNumber: lead.plot_number, bookedLeadId: lead.id, bookedCustomerName: lead.customer_name, byName }).catch(() => {});
        }
      }
      if (newStatus === "Contract") {
        celebrate({ event: "contract", customerName: lead.customer_name, plotNumber: lead.plot_number ?? null, amount: lead.contract_price ?? lead.budget ?? null, salesPerson: byName });
      }
      if (newStatus === "Loan Approved") {
        celebrate({ event: "loan", customerName: lead.customer_name, plotNumber: lead.plot_number ?? null, amount: lead.contract_price ?? lead.budget ?? null, salesPerson: byName });
      }
      // (v8.30) สาขา "Closed Deal" ตรงนี้ถูกลบ — ไปไม่ถึง เพราะการขอปิดการขายคืนค่าออกไปก่อนแล้วด้านบน
    }
    setSelectedLead(null);
    fetchLeads(dateStart, dateEnd, leadsLimit);
  };

  const exportCSV = () => {
    // v8.30: ครอบทุกช่องด้วย "..." + เบิ้ล " ภายใน (ชื่อ/หมายเหตุที่มี , " หรือขึ้นบรรทัดใหม่ไม่ทำให้คอลัมน์เลื่อน)
    // เบอร์โทรเขียนเป็น ="0812..." ให้ Excel เก็บเลข 0 นำหน้าไว้ · มี BOM นำหน้าให้ภาษาไทยแสดงถูก
    const q = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const qPhone = (v: unknown) => {
      const t = String(v ?? "").trim();
      return t ? q(`="${t.replace(/"/g, "")}"`) : q("");
    };
    const headers = ["ชื่อลูกค้า", "เบอร์โทร", "งบประมาณ", "แหล่งที่มา", "สถานะ", "AI Score", "หมายเหตุ"];
    const rows = leads.map((l) =>
      [q(l.customer_name), qPhone(l.phone), q(l.budget), q(l.source), q(l.status), q(l.ai_score ?? ""), q(l.notes ?? "")].join(",")
    );
    const csv = [headers.map(q).join(","), ...rows].join("\r\n");
    const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `crm-leads-${dateStart}-${dateEnd}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // ตรวจเบอร์โทรซ้ำขณะกรอกฟอร์ม — กันเซลล์คนละคนเพิ่มลูกค้ารายเดียวกัน
  // กัน null: ลูกค้าบางรายไม่มีเบอร์ (phone = null) — เดิม l.phone.replace ทำทั้งหน้า crash
  const formPhoneDigits = (form.phone ?? "").replace(/\D/g, "");
  const dupLead = formPhoneDigits.length >= 9
    ? leads.find(l => (l.phone ?? "").replace(/\D/g, "") === formPhoneDigits && l.id !== editingLead?.id)
    : null;
  // v8.11: เตือนชื่อใกล้เคียงตอนเพิ่มลูกค้าใหม่ — ลูกค้าที่ทักออนไลน์มักไม่ให้เบอร์ จึงจับด้วยเบอร์ไม่ได้
  // (เคสจริง: "คุณนนทกร" ทักเพจ แล้วมาโครงการถูกลงเป็นใบใหม่ "นายนนทกร ขอมสระน้อย")
  const similarLeads = showModal && !editingLead && (form.customer_name ?? "").trim().length >= 3
    ? findSimilarByName(allLeads as DupLead[], form.customer_name).filter((l) => l.id !== dupLead?.id)
    : [];

  // แยก render ของลิสต์ลูกค้าออกจาก state ของฟอร์ม/โมดัล
  // (กันไม่ให้ลิสต์ทั้งหมด re-render ทุกครั้งที่พิมพ์ในฟอร์มแก้ไข → แก้อาการ "เปิดแล้วค้าง")
  // handlers ในลิสต์จับเฉพาะ lead param + setter ที่เสถียร (openEdit จับ user) จึงปลอดภัย
  const leadsListEl = useMemo(() => (
    <>
      {loading ? [1, 2, 3].map((i) => <div key={i} className="h-20 rounded-2xl bg-aviva-card/50 animate-pulse" />) :
        filtered.length === 0 ? (
          <GlassCard className="p-8 text-center">
            <p className="text-aviva-secondary text-sm">ยังไม่มีลูกค้าในขั้นนี้</p>
          </GlassCard>
        ) : (
          filtered.slice(0, visibleCount).map((lead) => (
            <GlassCard key={lead.id} className="p-4 cursor-pointer active:scale-[0.98] transition-transform" onClick={() => setSelectedLead(lead)}>
              <div className="flex items-start justify-between gap-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {lead.lead_code && (
                      <span className="text-[10px] font-bold text-aviva-gold bg-aviva-gold/10 px-1.5 py-0.5 rounded-md border border-aviva-gold/20 flex-shrink-0">{lead.lead_code}</span>
                    )}
                    <h3 className="text-sm font-semibold text-aviva-text">{lead.customer_name}</h3>
                    <span className={clsx("text-[10px] font-medium px-1.5 py-0.5 rounded-full", sourceColor[lead.source] ?? "bg-gray-500/20 text-gray-400")}>{lead.source}</span>
                  </div>
                  <div className="flex items-center gap-3 mt-1.5">
                    <span className="flex items-center gap-1 text-xs text-aviva-secondary"><Phone size={10} />{phoneDisplay(lead.phone)}</span>
                    <span className="text-xs text-aviva-gold font-medium">{formatBudget(lead.budget)}</span>
                    {(lead.visit_date || lead.created_at) && (
                      <span className="text-[10px] text-blue-400">📅 {lead.visit_date ? new Date(lead.visit_date).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" }) : new Date(lead.created_at!).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" })}{lead.visit_time ? ` ${lead.visit_time}` : ""}</span>
                    )}
                  </div>
                  {lead.notes && <p className="text-[10px] text-aviva-secondary/70 mt-1 truncate">{lead.notes}</p>}
                  <p className="text-[10px] mt-1 text-aviva-secondary/80">👤 เซลล์: <span className="text-aviva-text font-medium">{lead.assigned_to || "ยังไม่ระบุ"}</span></p>
                  {lead.plot_number && (
                    <span className="inline-flex items-center gap-1 mt-1 text-[10px] font-bold text-aviva-gold bg-aviva-gold/10 border border-aviva-gold/20 px-1.5 py-0.5 rounded-md">
                      <MapPin size={8} /> แปลง {lead.plot_number}
                    </span>
                  )}
                  {lead.next_follow_up_date && (() => {
                    const due = new Date(lead.next_follow_up_date);
                    const today = new Date(); today.setHours(0,0,0,0);
                    const overdue = due < today;
                    const isToday = due.toDateString() === today.toDateString();
                    return (
                      <span className={clsx("inline-flex items-center gap-1 mt-1 text-[10px] px-1.5 py-0.5 rounded-md font-medium",
                        overdue ? "bg-red-500/20 text-red-400 border border-red-500/30" : isToday ? "bg-orange-500/20 text-orange-400 border border-orange-500/30" : "bg-aviva-bg text-aviva-secondary border border-aviva-gold/10"
                      )}>
                        {overdue ? "⚠ เลยนัด" : isToday ? "🔔 วันนี้"  : "📅"} ติดตาม {due.toLocaleDateString("th-TH", { day: "numeric", month: "short" })}
                      </span>
                    );
                  })()}
                  <div className="flex items-center gap-2 mt-2">
                    <button onClick={(e) => openCall(lead, e)} className="flex items-center gap-1 px-2 py-1 bg-green-500/20 text-green-400 border border-green-500/30 rounded-lg text-[10px] font-medium">
                      <PhoneCall size={10} /> โทร
                    </button>
                    <button onClick={(e) => openChat(lead, e)} className="flex items-center gap-1 px-2 py-1 bg-blue-500/20 text-blue-400 border border-blue-500/30 rounded-lg text-[10px] font-medium">
                      <MessageCircle size={10} />{["TikTok", "Instagram"].includes(lead.source) ? lead.source : "LINE"}
                    </button>
                    <button onClick={(e) => { e.stopPropagation(); printQuote(lead); }} className="flex items-center gap-1 px-2 py-1 bg-aviva-gold/10 text-aviva-gold border border-aviva-gold/20 rounded-lg text-[10px] font-medium">
                      <Printer size={10} /> ใบเสนอ
                    </button>
                    {BOOKING_STATUSES.includes(lead.status) && (
                      <button onClick={(e) => { e.stopPropagation(); printBookingLetter(lead); }} className="flex items-center gap-1 px-2 py-1 bg-orange-500/10 text-orange-400 border border-orange-500/20 rounded-lg text-[10px] font-medium">
                        <Printer size={10} /> ใบจอง
                      </button>
                    )}
                    {(lead.status === "Booking" || lead.status === "Closed Deal") && (
                      <button onClick={(e) => { e.stopPropagation(); printContract(lead); }} className="flex items-center gap-1 px-2 py-1 bg-purple-500/10 text-purple-400 border border-purple-500/20 rounded-lg text-[10px] font-medium">
                        <Printer size={10} /> สัญญา
                      </button>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button onClick={(e) => openEdit(lead, e)} className="p-1.5 rounded-lg bg-aviva-bg border border-aviva-gold/10 hover:border-aviva-gold/40 transition-all">
                    <Pencil size={12} className="text-aviva-secondary" />
                  </button>
                  <div className="flex flex-col items-center gap-0.5">
                    <Star size={12} className="text-aviva-gold" />
                    <span className={clsx("text-lg font-bold", scoreColor(lead.ai_score ?? 0))}>{lead.ai_score ?? "—"}</span>
                    <span className="text-[9px] text-aviva-secondary">AI Score</span>
                  </div>
                </div>
              </div>
            </GlassCard>
          ))
        )}
      {!loading && filtered.length > visibleCount && (
        <button onClick={() => setVisibleCount((v) => v + PAGE_SIZE)}
          className="w-full py-2.5 rounded-xl border border-aviva-gold/30 text-aviva-gold text-xs font-semibold bg-aviva-gold/5 active:scale-[0.98] transition-all">
          แสดงเพิ่ม (เหลืออีก {filtered.length - visibleCount} ราย)
        </button>
      )}
      {!loading && filtered.length > 0 && (
        <p className="text-center text-[11px] text-aviva-secondary/60 py-2">
          แสดง {Math.min(visibleCount, filtered.length)} จาก {filtered.length} รายการ
        </p>
      )}
    </>
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ), [filtered, loading, user, visibleCount]);

  return (
    <div className="min-h-screen bg-aviva-bg pb-36">
      <div className="sticky top-0 z-40 bg-aviva-bg/95 border-b border-aviva-gold/10 px-4 pt-12 pb-4">
        <div className="max-w-lg mx-auto">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h1 className="text-xl font-bold text-aviva-text">CRM · ฝ่ายขาย</h1>
              <p className="text-xs text-aviva-secondary mt-0.5">
                {loading ? "กำลังโหลด..." : `${leads.length} ราย · ปิดการขาย ${closeRate}%`}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button onClick={() => setShowAI(a => !a)} className={clsx("flex items-center gap-1.5 border text-xs font-bold px-3 py-2 rounded-xl transition-all", showAI ? "bg-aviva-gold text-aviva-bg border-aviva-gold" : "bg-aviva-card border-aviva-gold/20 text-aviva-secondary")}>
                <Bot size={13} /> AI
              </button>
              <button onClick={exportCSV} className="flex items-center gap-1.5 bg-aviva-card border border-aviva-gold/20 text-aviva-secondary text-xs font-bold px-3 py-2 rounded-xl">
                <Download size={13} /> ส่งออกข้อมูล
              </button>
              <button onClick={openAdd} className="flex items-center gap-1.5 bg-aviva-gold text-aviva-bg text-xs font-bold px-3 py-2 rounded-xl">
                <Plus size={14} /> เพิ่มลูกค้า
              </button>
            </div>
          </div>
          <PeriodFilter period={period} onChange={handlePeriodChange} />
        </div>
      </div>

      {showAI && (
        <div className="max-w-lg mx-auto px-4 py-3 border-t border-aviva-gold/10 bg-aviva-bg/80">
          <div className="bg-aviva-card rounded-2xl border border-aviva-gold/20 overflow-hidden">
            <div className="px-3 py-2 border-b border-aviva-gold/10 flex items-center gap-2">
              <Bot size={12} className="text-aviva-gold" />
              <span className="text-xs font-semibold text-aviva-gold">AVIVA AI — ฝ่ายขาย</span>
            </div>
            <div className="h-44 overflow-y-auto p-3 space-y-2">
              {aiMsgs.map((m, i) => (
                <div key={i} className={clsx("flex", m.role === "user" ? "justify-end" : "justify-start")}>
                  <div className={clsx("max-w-[85%] rounded-xl px-3 py-1.5 text-xs", m.role === "user" ? "bg-aviva-gold text-aviva-bg" : "bg-aviva-bg text-aviva-text border border-aviva-gold/10")}>
                    {m.text}
                  </div>
                </div>
              ))}
              {aiLoading && <div className="flex justify-start"><div className="bg-aviva-bg border border-aviva-gold/10 rounded-xl px-3 py-1.5 text-xs text-aviva-secondary">กำลังคิด...</div></div>}
              <div ref={aiEndRef} />
            </div>
            <div className="flex items-center gap-2 p-2 border-t border-aviva-gold/10">
              <input value={aiInput} onChange={e => setAiInput(e.target.value)} onKeyDown={e => e.key === "Enter" && sendAiMsg()}
                placeholder="ถามเกี่ยวกับ CRM..." className="flex-1 bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-1.5 text-xs text-aviva-text outline-none focus:border-aviva-gold/50 placeholder:text-aviva-secondary/40" />
              <button aria-label="ส่ง" onClick={sendAiMsg} disabled={!aiInput.trim() || aiLoading} className="p-1.5 rounded-xl bg-aviva-gold text-aviva-bg disabled:opacity-40">
                <Send size={12} />
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="px-4 py-5 max-w-lg mx-auto space-y-5">
        {/* คิวติดตามลูกค้าทีละชุด 10 ราย เรียงตามความสำคัญ — งานที่ต้องทำก่อนอย่างอื่นของวัน */}
        <FollowupQueueCard />
        <DeptBriefingPanel dept="sales" label="ฝ่ายขาย" />
        <DeptAIChat dept="sales" label="AI ผู้จัดการฝ่ายขาย" />
        {/* KPI row */}
        <div className="grid grid-cols-4 gap-2">
          {[
            { label: "ทั้งหมด", value: leads.length, color: "text-aviva-text", filter: "all" },
            { label: "จอง", value: stageCounts["Booking"] ?? 0, color: "text-aviva-gold", filter: "Booking" },
            { label: "ทำสัญญา", value: stageCounts["Contract"] ?? 0, color: "text-blue-400", filter: "Contract" },
            { label: "โอนแล้ว", value: closedCount, color: "text-green-400", filter: "Closed Deal" },
          ].map(({ label, value, color, filter }) => (
            <button key={label} onClick={() => setKpiModal(filter)} className="active:scale-[0.96] transition-transform w-full">
              <GlassCard className="p-3 text-center">
                <p className={clsx("text-xl font-bold", color)}>{value}</p>
                <p className="text-[10px] text-aviva-secondary mt-0.5">{label}</p>
              </GlassCard>
            </button>
          ))}
        </div>

        {/* AI Insight */}
        {leads.length > 0 && closeRate < 20 && (
          <AIInsightPanel type="warning" priority="medium"
            title={`อัตราปิดการขายต่ำ (${closeRate}%)`}
            message="ควรเพิ่มการ follow-up ลูกค้าที่อยู่ในขั้น Site Visit และ Booking เพื่อเร่งปิดการขาย" />
        )}
        {closedCount > 0 && (
          <AIInsightPanel type="success" priority="low"
            title={`ปิดการขายแล้ว ${closedCount} ราย`}
            message={`ยอดขายรวมประมาณ ฿${(leads.filter(l => l.status === "Closed Deal").reduce((s, l) => s + Number(l.contract_price ?? l.budget), 0) / 1_000_000).toFixed(1)}M ในช่วงที่เลือก`} />
        )}

        {/* Main tabs */}
        <div className="flex gap-2">
          {([[ "pipeline", "รายชื่อลูกค้า"], ["map", "แผนผัง"], ["team", "ผลงานทีม"]] as [MainTab, string][]).map(([k, l]) => (
            <button key={k} onClick={() => setMainTab(k)}
              className={clsx("flex-1 py-2 rounded-xl text-xs font-medium border transition-all flex items-center justify-center gap-1",
                mainTab === k ? "bg-aviva-gold text-aviva-bg border-aviva-gold" : "bg-aviva-card text-aviva-secondary border-aviva-gold/10"
              )}>
              {k === "map" && <MapPin size={11} />}{l}
            </button>
          ))}
        </div>

        {mainTab === "pipeline" && (
          <>
            <div className="space-y-2">
              <div className="relative">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-aviva-secondary" />
                <input type="text" placeholder="ค้นหา: ชื่อ · รหัส · เบอร์ · แปลง · ชื่อใน LINE …" value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full bg-aviva-card border border-aviva-gold/10 rounded-xl pl-8 pr-9 py-2.5 text-sm text-aviva-text placeholder:text-aviva-secondary/50 outline-none focus:border-aviva-gold/40" />
                {search && (
                  <button onClick={() => setSearch("")} aria-label="ล้างคำค้น"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-aviva-secondary active:scale-95">
                    <X size={15} />
                  </button>
                )}
              </div>
              <p className="text-[10px] text-aviva-secondary/80 leading-relaxed px-0.5">{SEARCH_HINT}</p>

              {/* ตัวกรองด่วน — กดแล้วได้คำตอบทันทีโดยไม่ต้องรู้ว่าจะพิมพ์อะไร */}
              <div className="flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1">
                {QUICK_FILTERS.map((q) => (
                  <button key={q.value} onClick={() => setQuickFilter(q.value)}
                    className={clsx("flex-shrink-0 px-2.5 py-1 rounded-full text-[11px] font-medium border transition-all",
                      quickFilter === q.value
                        ? "bg-aviva-gold text-aviva-bg border-aviva-gold"
                        : "bg-aviva-card text-aviva-secondary border-aviva-gold/10")}>
                    {q.label}
                  </button>
                ))}
              </div>

              {/* ค้นตามวันนัดติดตาม — เลือกวันเอง หรือแตะวันที่มีลูกค้ากองรวมกันมาก */}
              <div className="rounded-xl border border-aviva-gold/10 bg-aviva-card/60 px-3 py-2 space-y-1.5">
                <div className="flex items-center gap-2">
                  <label htmlFor="crm-followup-date" className="text-[11px] text-aviva-secondary flex-shrink-0">📅 วันนัดติดตาม</label>
                  <input id="crm-followup-date" type="date" value={followupDate}
                    onChange={(e) => setFollowupDate(e.target.value)}
                    className="flex-1 min-w-0 bg-aviva-bg border border-aviva-gold/15 rounded-lg px-2 py-1 text-[12px] text-aviva-text outline-none focus:border-aviva-gold/40" />
                  {followupDate && (
                    <button onClick={() => setFollowupDate("")} className="text-[11px] text-aviva-gold underline flex-shrink-0">ล้าง</button>
                  )}
                </div>
                {followupClumps.length > 0 && (
                  <div>
                    <p className="text-[10px] text-aviva-secondary/80">วันที่มีลูกค้านัดรวมกันมาก — แตะเพื่อดูรายชื่อ:</p>
                    <div className="flex gap-1.5 overflow-x-auto pb-0.5 mt-1">
                      {followupClumps.map(([d, n]) => (
                        <button key={d} onClick={() => setFollowupDate(followupDate === d ? "" : d)}
                          className={clsx("flex-shrink-0 px-2 py-0.5 rounded-full text-[11px] border",
                            followupDate === d
                              ? "bg-aviva-gold text-aviva-bg border-aviva-gold"
                              : d < thaiDateStr()
                                ? "bg-red-500/10 text-red-300 border-red-500/30"
                                : "bg-aviva-bg text-aviva-secondary border-aviva-gold/15")}>
                          {new Date(d + "T00:00:00").toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "2-digit" })} · {n} ราย
                        </button>
                      ))}
                    </div>
                    <p className="text-[10px] text-aviva-secondary/70 mt-1">สีแดง = เลยวันนัดแล้ว</p>
                  </div>
                )}
              </div>

              {(search || quickFilter !== "none" || followupDate) && (
                <p className="text-[11px] text-aviva-gold px-0.5">
                  เจอ {filtered.length} ราย
                  {search ? ` จากคำค้น “${search}”` : ""}
                  {quickFilter !== "none" ? ` · ตัวกรอง “${QUICK_FILTERS.find((q) => q.value === quickFilter)?.label}”` : ""}
                  {followupDate ? ` · นัดติดตามวันที่ ${new Date(followupDate + "T00:00:00").toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" })}` : ""}
                </p>
              )}

              {dupGroups.length > 0 && (
                <button onClick={() => setShowDupPanel((v) => !v)}
                  className="w-full text-left rounded-xl border border-orange-500/35 bg-orange-500/5 px-3 py-2.5">
                  <p className="text-[13px] font-bold text-orange-400">
                    👥 น่าจะเป็นลูกค้ารายเดียวกันที่ลงข้อมูลหลายครั้ง {dupGroups.length} กลุ่ม
                  </p>
                  <p className="text-[11px] text-aviva-secondary mt-0.5">
                    {showDupPanel ? "แตะเพื่อซ่อน" : "แตะเพื่อตรวจและรวมเป็นรายเดียว"} — {user?.isManager ? "ระบบไม่รวมให้เอง ต้องให้ผู้บริหารยืนยัน" : "พนักงานกด \"ขอรวม\" แล้วผู้บริหารอนุมัติ"}
                  </p>
                </button>
              )}

              {showDupPanel && (
                <div className="space-y-2.5">
                  {Object.keys(pendingMerges).length > 0 && (
                    <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 px-3 py-2">
                      <p className="text-[12px] font-semibold text-amber-300">⏳ คำขอรวมใบซ้ำรอผู้บริหารอนุมัติ {Object.keys(pendingMerges).length} รายการ</p>
                      {Object.values(pendingMerges).map((p) => (
                        <p key={p.doc} className="text-[11px] text-aviva-secondary mt-0.5 leading-relaxed">{p.doc}</p>
                      ))}
                    </div>
                  )}
                  {dupGroups.map((g) => {
                    // ใบตัวจริง = ที่ผู้ใช้เลือกเอง ถ้าไม่ได้เลือก ใช้ใบที่ข้อมูลครบที่สุด
                    const sorted = sortByCompleteness(g.leads as DupLead[]);
                    const picked = sorted.find((x) => x.id === primaryPick[g.key]);
                    const primary = picked ?? sorted[0];
                    const items = [primary, ...sorted.filter((x) => x.id !== primary.id)];
                    const diffs = diffFields(items);
                    return (
                      <GlassCard key={g.key} className="p-3 border-orange-500/25">
                        <p className="text-[11px] text-orange-300 font-semibold">{DUP_REASON_LABEL[g.reason]}</p>
                        <div className="mt-2 space-y-1.5">
                          {items.map((l, i) => (
                            <div key={l.id} className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="text-[13px] text-aviva-text truncate">
                                  {i === 0 && <span className="text-[10px] text-green-400 font-bold mr-1">{picked ? "ตัวจริง(เลือกเอง)" : "ตัวจริง(แนะนำ)"}</span>}
                                  {l.lead_code} · {l.customer_name}
                                </p>
                                <p className="text-[11px] text-aviva-secondary">
                                  {l.plot_number != null ? `แปลง ${l.plot_number} · ` : ""}
                                  {STATUS_TH[(l.status ?? "") as LeadStatus] ?? l.status}
                                  {l.contract_price ? ` · ฿${Number(l.contract_price).toLocaleString("th-TH")}` : ""}
                                  {l.assigned_to ? ` · ${l.assigned_to}` : ""}
                                </p>
                              </div>
                              {i > 0 && (
                                <div className="flex-shrink-0 flex flex-col items-end gap-1">
                                  {pendingMerges[l.id] ? (
                                    <span className="px-2 py-1 rounded-lg bg-amber-500/10 text-amber-300 border border-amber-500/30 text-[10px] font-semibold">
                                      ⏳ รออนุมัติรวมเข้า {pendingMerges[l.id].primaryCode}
                                    </span>
                                  ) : (
                                    <button onClick={() => {
                                      const reason = window.prompt(`เหตุผลที่เป็นคนเดียวกัน (เช่น เบอร์เดียวกัน / ทักเพจก่อนมาโครงการ)`, DUP_REASON_LABEL[g.reason].split(" — ")[0]);
                                      if (reason === null) return;
                                      submitMerge(l.id, primary.id, reason);
                                    }}
                                      disabled={merging === l.id}
                                      className="px-2 py-1 rounded-lg bg-orange-500/10 text-orange-300 border border-orange-500/30 text-[11px] font-semibold disabled:opacity-50">
                                      {merging === l.id ? "กำลังส่ง…" : user?.isManager ? `รวมเข้า ${primary.lead_code}` : `ขอรวมเข้า ${primary.lead_code}`}
                                    </button>
                                  )}
                                  <button onClick={() => setPrimaryPick((prev) => ({ ...prev, [g.key]: l.id }))}
                                    className="text-[10px] text-aviva-secondary underline">
                                    ใช้ใบนี้เป็นตัวจริงแทน
                                  </button>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                        {diffs.length > 0 && (
                          <div className="mt-2 pt-2 border-t border-orange-500/15">
                            <p className="text-[11px] text-amber-400 font-semibold">⚠️ ช่องที่ค่าไม่เหมือนกัน — ดูก่อนรวม</p>
                            <div className="mt-1 space-y-0.5">
                              {diffs.map((d) => (
                                <p key={d.field} className="text-[11px] text-aviva-secondary leading-relaxed">
                                  <span className="text-aviva-text">{d.label}:</span>{" "}
                                  {d.values.map((v) => `${v.leadCode} = ${v.value || "—"}`).join("  |  ")}
                                </p>
                              ))}
                            </div>
                            <p className="text-[10px] text-aviva-secondary/80 mt-1.5 leading-relaxed">
                              ระบบ<b>ไม่ย้ายค่าให้เอง</b> เพราะเป็นข้อมูลการขายจริง — ถ้าใบที่จะรวมมีค่าที่ต้องเก็บไว้
                              ให้เปิดใบตัวจริงแล้วกรอกค่านั้นก่อน แล้วค่อยกดรวม
                            </p>
                          </div>
                        )}
                        <p className="text-[10px] text-aviva-secondary/70 mt-2 leading-relaxed">
                          รวมแล้ว<b>ไม่ลบข้อมูล</b> — ใบซ้ำจะถูกตัดออกจากการนับยอดและคิวติดตาม แต่ยังเปิดดูได้ และ<b>แยกกลับได้</b>
                        </p>
                      </GlassCard>
                    );
                  })}
                </div>
              )}

              {mergedLeads.length > 0 && (
                <details className="rounded-xl border border-aviva-gold/15 bg-aviva-card/60 px-3 py-2">
                  <summary className="text-[12px] text-aviva-secondary cursor-pointer">
                    ใบที่รวมเป็นลูกค้าซ้ำไปแล้ว {mergedLeads.length} ใบ (ไม่ถูกนับในยอด) — แตะเพื่อดู{user?.isManager ? "/แยกกลับ" : ""}
                  </summary>
                  <div className="mt-2 space-y-1.5">
                    {mergedLeads.map((l) => {
                      const into = allLeads.find((x) => x.id === l.duplicate_of);
                      return (
                        <div key={l.id} className="flex items-center justify-between gap-2">
                          <p className="text-[12px] text-aviva-secondary truncate">
                            {l.lead_code} · {l.customer_name}
                            <span className="text-aviva-secondary/70"> → รวมเข้า {into?.lead_code ?? "?"}</span>
                          </p>
                          {user?.isManager && (
                            <button onClick={() => handleUnmarkDuplicate(l.id)} disabled={merging === l.id}
                              className="flex-shrink-0 px-2 py-1 rounded-lg border border-aviva-gold/20 text-aviva-gold text-[11px] disabled:opacity-50">
                              {merging === l.id ? "…" : "แยกกลับ"}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </details>
              )}
            </div>

            <div>
              <SectionHeader title="รายชื่อลูกค้า" subtitle="แตะเพื่อกรองตามสถานะ" />
              <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1">
                {(["all", ...crmStages] as (LeadStatus | "all")[]).map((stage) => {
                  const label = stage === "all" ? "ทั้งหมด" : (STATUS_TH[stage] ?? stage);
                  const count = stage === "all" ? leads.length : (stageCounts[stage] ?? 0);
                  return (
                    <button key={stage} onClick={() => setActiveStage(stage)}
                      className={clsx("flex-shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition-all",
                        activeStage === stage ? "bg-aviva-gold text-aviva-bg border-aviva-gold" : "bg-aviva-card text-aviva-secondary border-aviva-gold/10"
                      )}>
                      {label}
                      <span className={clsx("text-[10px] font-bold px-1.5 py-0.5 rounded-full",
                        activeStage === stage ? "bg-aviva-bg/20 text-aviva-bg" : "bg-aviva-gold/10 text-aviva-gold"
                      )}>
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {assigneeFilter && (
              <div className="flex items-center justify-between gap-2 bg-aviva-gold/10 border border-aviva-gold/30 rounded-xl px-3 py-2 mb-3">
                <span className="text-xs text-aviva-text truncate">👤 ลูกค้าของ <span className="font-bold text-aviva-gold">{assigneeFilter}</span> · {filtered.length} ราย</span>
                <button onClick={() => setAssigneeFilter(null)} className="text-[11px] text-aviva-secondary underline flex-shrink-0">ล้างตัวกรอง</button>
              </div>
            )}
            <div className="space-y-3">
              {leadsListEl}
            </div>
          </>
        )}

        {mainTab === "map" && (
          <div className="space-y-4">
            <SectionHeader title="แผนผังโครงการ" subtitle="สถานะโครงการ AVIVA Private 31 Units" />
            <div className="flex flex-wrap gap-1.5 text-[10px]">
              {[["bg-orange-500/20 border-orange-500/30 text-orange-400","ว่าง"],["bg-yellow-500/20 border-yellow-500/30 text-yellow-400","จอง"],["bg-blue-500/20 border-blue-500/30 text-blue-400","ทำสัญญา"],["bg-green-500/20 border-green-500/30 text-green-400","โอนแล้ว"]].map(([cls,lbl])=>(
                <span key={lbl} className={clsx("px-2 py-0.5 rounded-full border",cls)}>{lbl}</span>
              ))}
            </div>
            <div className="grid grid-cols-5 gap-1.5">
              {Array.from({ length: PLOT_COUNT }, (_, i) => i + 1).map((n) => {
                const house = houses.find(h => h.plot_number === n);
                const bookedLead = leads.find(l => l.plot_number && l.plot_number === n && BOOKING_STATUSES.includes(l.status));
                const contractLead = leads.find(l => l.plot_number && l.plot_number === n && l.status === "Contract");
                const soldLead = leads.find(l => l.plot_number && l.plot_number === n && l.status === "Closed Deal");
                const st = house?.status ?? "available";
                const isSold = st === "sold" || st === "completed" || !!soldLead;
                const isContract = !!contractLead && !isSold;
                const isBooked = !!bookedLead && !isSold && !isContract;
                const cellCls = isSold
                  ? "bg-green-500/20 border-green-500/30 text-green-400"
                  : isContract
                  ? "bg-blue-500/20 border-blue-500/30 text-blue-400"
                  : isBooked
                  ? "bg-yellow-500/20 border-yellow-500/30 text-yellow-400"
                  : "bg-orange-500/20 border-orange-500/30 text-orange-400";
                const interestedCount = !isBooked && !isSold ? leads.filter(l => l.plot_number === n && !BOOKING_STATUSES.includes(l.status)).length : 0;
                return (
                  <button key={n} onClick={() => setMapPlotModal(n)}
                    className={clsx("border rounded-xl p-2 text-center cursor-pointer active:scale-95 transition-all", cellCls)}>
                    <p className="text-base font-black leading-none">{house?.house_model ? `${house.house_model.charAt(0)}${n}` : String(n)}</p>
                    <p className="text-[10px] leading-tight opacity-80 mt-0.5">{house ? `${house.land_size ?? "—"}ตร.ว.` : "—"}</p>
                    {isBooked && <p className="text-[9px] mt-0.5 truncate font-medium">{bookedLead!.customer_name.split(" ")[0]}</p>}
                    {isContract && <p className="text-[9px] mt-0.5 truncate font-medium">{contractLead!.customer_name.split(" ")[0]}</p>}
                    {isSold && <p className="text-[9px] mt-0.5 font-medium">{soldLead ? soldLead.customer_name.split(" ")[0] : "โอนแล้ว"}</p>}
                    {interestedCount > 0 && <p className="text-[9px] mt-0.5 opacity-70">{interestedCount} สนใจ</p>}
                  </button>
                );
              })}
            </div>
            <div className="grid grid-cols-4 gap-2 mt-2">
              {[
                { label: "ว่าง", count: Array.from({length:PLOT_COUNT},(_,i)=>i+1).filter(n => { const h=houses.find(x=>x.plot_number===n); const sold=h?.status==="sold"||h?.status==="completed"||leads.some(l=>l.plot_number===n&&l.status==="Closed Deal"); const b=!sold&&leads.some(l=>l.plot_number===n&&BOOKING_STATUSES.includes(l.status)); const c=!sold&&!b&&leads.some(l=>l.plot_number===n&&l.status==="Contract"); return !sold&&!b&&!c; }).length, color: "text-orange-400" },
                { label: "จอง/Booking", count: leads.filter(l=>l.status==="Booking"&&l.plot_number).length, color: "text-yellow-400" },
                { label: "ทำสัญญา", count: leads.filter(l=>l.status==="Contract"&&l.plot_number).length, color: "text-blue-400" },
                { label: "โอนแล้ว", count: leads.filter(l=>l.status==="Closed Deal"&&l.plot_number).length, color: "text-green-400" },
              ].map(({label,count,color}) => (
                <GlassCard key={label} className="p-3 text-center">
                  <p className={clsx("text-lg font-bold", color)}>{count}</p>
                  <p className="text-[10px] text-aviva-secondary">{label}</p>
                </GlassCard>
              ))}
            </div>
          </div>
        )}

        {mainTab === "team" && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <SectionHeader title="ผลงานทีมขาย" subtitle={`ช่วงที่เลือก · ${leads.length} Leads รวม`} />
              <button onClick={() => setShowActModal(true)}
                className="flex items-center gap-1.5 bg-aviva-gold text-aviva-bg text-xs font-bold px-3 py-2 rounded-xl flex-shrink-0">
                <Plus size={13} /> บันทึกกิจกรรม
              </button>
            </div>
            {/* ติดตามลูกค้าเก่าไปถึงไหนแล้ว — คำถามแรกที่ผู้บริหารถาม จึงอยู่บนสุด (Pom สั่ง 19 ต.ค. 69) */}
            {user?.isManager && <FollowupReportCard />}
            {/* ช่องทางไหนทำให้ลูกค้ามาจองได้ — ข้อมูลไว้ตัดสินใจเรื่องงบ/ช่องทางสื่อสาร */}
            <ChannelConversionCard />
            {teamStats.length > 0 && (
              <GlassCard gold className="p-4">
                <p className="text-xs font-semibold text-aviva-gold mb-3">ภาพรวมทีม (KPI)</p>
                <div className="grid grid-cols-4 gap-2">
                  {[
                    { label: "ยอดขายรวม", value: `฿${(teamKpi.revenue / 1_000_000).toFixed(1)}M`, color: "text-aviva-gold" },
                    { label: "ปิดได้", value: teamKpi.closed, color: "text-green-400" },
                    { label: "จองอยู่", value: teamKpi.booking, color: "text-blue-400" },
                    { label: "อัตราปิดเฉลี่ย", value: `${teamKpi.avgClose}%`, color: "text-aviva-text" },
                  ].map(({ label, value, color }) => (
                    <div key={label} className="text-center bg-aviva-bg rounded-xl p-2">
                      <p className={clsx("text-base font-bold", color)}>{value}</p>
                      <p className="text-[9px] text-aviva-secondary mt-0.5 leading-tight">{label}</p>
                    </div>
                  ))}
                </div>
                <p className="text-[10px] text-aviva-secondary mt-2.5 flex items-center gap-1">
                  <TrendingUp size={11} className="text-aviva-gold" /> ผู้ทำยอดสูงสุด: <b className="text-aviva-text">{teamKpi.top}</b>
                </p>
              </GlassCard>
            )}
            {user?.isManager && <WeeklyIntakeWidget />}
            {salesActs.length > 0 && (
              <GlassCard className="p-4">
                <p className="text-xs font-semibold text-aviva-gold mb-2">กิจกรรมล่าสุด</p>
                <div className="space-y-1.5">
                  {salesActs.slice(0, 10).map((a) => (
                    <div key={a.id} className="flex items-start gap-2">
                      <span className="w-1.5 h-1.5 rounded-full bg-orange-400 flex-shrink-0 mt-1.5" />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1 flex-wrap">
                          <span className="text-xs text-aviva-text">{a.activity_type}</span>
                          {a.note && <span className="text-[10px] text-aviva-secondary truncate">— {a.note}</span>}
                          <span className="text-[10px] text-aviva-secondary/50 ml-auto flex-shrink-0">
                            {new Date(a.activity_date).toLocaleDateString("th-TH", { day: "numeric", month: "short" })}
                          </span>
                        </div>
                        {a.created_by_name && (
                          <span className="text-[9px] text-aviva-gold bg-aviva-gold/10 px-1.5 py-0.5 rounded-full">โดย {a.created_by_name}</span>
                        )}
                        {(a.photo_urls?.length ? a.photo_urls : (a.photo_url ? [a.photo_url] : [])).length > 0 && (
                          <div className="flex flex-wrap gap-1.5 mt-1">
                            {(a.photo_urls?.length ? a.photo_urls : [a.photo_url!]).map((purl, idx) => (
                              <SignedImg key={idx} src={purl} alt="รูปกิจกรรม" link imgClassName="w-16 h-16 rounded-lg object-cover border border-aviva-gold/20" />
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </GlassCard>
            )}
            {teamStats.length === 0 ? (
              <GlassCard className="p-8 text-center">
                <TrendingUp size={28} className="text-aviva-secondary/30 mx-auto mb-2" />
                <p className="text-aviva-secondary text-sm">ยังไม่มีข้อมูลในช่วงนี้</p>
              </GlassCard>
            ) : (
              teamStats.map((s, i) => {
                const medal = i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : null;
                return (
                <GlassCard key={s.name} gold={i === 0} className="p-4 cursor-pointer active:scale-[0.99] transition-transform"
                  onClick={() => { setAssigneeFilter(s.name); setActiveStage("all"); setMainTab("pipeline"); }}>
                  <div className="flex items-start justify-between gap-3 mb-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className={clsx(
                        "flex-shrink-0 w-7 h-7 rounded-full flex items-center justify-center text-sm font-bold",
                        i === 0 ? "bg-aviva-gold/20 text-aviva-gold" : "bg-aviva-bg text-aviva-secondary"
                      )}>{medal ?? i + 1}</span>
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-aviva-text truncate">{s.name}</p>
                        <p className="text-xs text-aviva-secondary">{s.total} Leads · แตะดูลูกค้าทั้งหมด →</p>
                      </div>
                    </div>
                    <div className="text-right">
                      <p className="text-lg font-bold text-aviva-gold">{s.closeRate}%</p>
                      <p className="text-[10px] text-aviva-secondary">อัตราปิด</p>
                    </div>
                  </div>
                  <div className="grid grid-cols-4 gap-2">
                    {[
                      { label: "Site Visit", value: s.siteVisit, color: "text-blue-400" },
                      { label: "Booking", value: s.booking, color: "text-aviva-gold" },
                      { label: "โอนแล้ว", value: s.closed, color: "text-green-400" },
                      { label: "ยอดขาย", value: `฿${(s.revenue / 1_000_000).toFixed(1)}M`, color: "text-aviva-text" },
                    ].map(({ label, value, color }) => (
                      <div key={label} className="text-center bg-aviva-bg rounded-xl p-2">
                        <p className={clsx("text-sm font-bold", color)}>{value}</p>
                        <p className="text-[9px] text-aviva-secondary mt-0.5">{label}</p>
                      </div>
                    ))}
                  </div>
                </GlassCard>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Add Activity Modal */}
      {showActModal && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70" role="presentation">
          <div className="w-full max-w-lg bg-aviva-card rounded-t-3xl p-6 pb-10 space-y-4 mb-14" role="dialog" aria-modal="true" aria-labelledby="activity-modal-title">
            <div className="flex items-center justify-between">
              <h2 id="activity-modal-title" className="text-lg font-bold text-aviva-text">บันทึกกิจกรรมรายวัน</h2>
              <button onClick={() => setShowActModal(false)} aria-label="ปิด"><X size={20} className="text-aviva-secondary" /></button>
            </div>
            <div className="space-y-3">
              <div>
                <label htmlFor="crmform-activity_type" className="text-xs text-aviva-secondary mb-1 block">ประเภทกิจกรรม</label>
                <div className="grid grid-cols-2 gap-2">
                  {["รับลูกค้า Walk-in", "โทรออก", "นัดหมาย", "โอนกรรมสิทธิ์", "Site Visit", "อื่นๆ"].map(t => (
                    <button key={t} onClick={() => setActForm(f => ({ ...f, activity_type: t }))}
                      className={clsx("py-2.5 rounded-xl text-xs font-medium border transition-all",
                        actForm.activity_type === t
                          ? "bg-aviva-gold text-aviva-bg border-aviva-gold"
                          : "bg-aviva-bg text-aviva-secondary border-aviva-gold/10"
                      )}>{t}</button>
                  ))}
                </div>
              </div>
              <div>
                <label htmlFor="crmform-activity_date" className="text-xs text-aviva-secondary mb-1 block">วันที่กิจกรรม</label>
                <input id="crmform-activity_date" type="date" value={actForm.activity_date} onChange={e => setActForm(f => ({ ...f, activity_date: e.target.value }))}
                  className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
              </div>
              <div>
                <label htmlFor="crmform-onBehalfOf" className="text-xs text-aviva-secondary mb-1 block">บันทึกในนามของ (ไม่บังคับ)</label>
                <input id="crmform-onBehalfOf" type="text" placeholder={user?.full_name ?? "ชื่อพนักงาน"} value={actForm.onBehalfOf} onChange={e => setActForm(f => ({ ...f, onBehalfOf: e.target.value }))}
                  className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
              </div>
              <div>
                <label htmlFor="crmform-activity_note" className="text-xs text-aviva-secondary mb-1 block">หมายเหตุ</label>
                <textarea id="crmform-activity_note" value={actForm.note} onChange={e => setActForm(f => ({ ...f, note: e.target.value }))} rows={2}
                  placeholder="รายละเอียดเพิ่มเติม..."
                  className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2 text-sm text-aviva-text outline-none focus:border-aviva-gold/50 resize-none" />
              </div>
              <div>
                <label className="text-xs text-aviva-secondary mb-1 block">รูปภาพ (ไม่บังคับ · เลือกได้หลายรูป)</label>
                <MultiPhotoInput value={actForm.photos} onChange={(photos) => setActForm(f => ({ ...f, photos }))} label="เลือกรูป" />
              </div>
              <button onClick={handleAddActivity} disabled={savingAct || !actForm.activity_type}
                className="w-full bg-aviva-gold text-aviva-bg font-bold py-3 rounded-xl text-sm disabled:opacity-50">
                {savingAct ? (uploadingActPhoto ? "กำลังอัพโหลดรูป..." : "กำลังบันทึก...") : "บันทึกกิจกรรม"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CRM Log Modal */}
      {crmLogLead && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70" role="presentation">
          <div className="w-full max-w-lg bg-aviva-card rounded-t-3xl p-6 pb-10 space-y-4 mb-14" role="dialog" aria-modal="true" aria-labelledby="contact-log-modal-title">
            <div className="flex items-center justify-between">
              <div>
                <h2 id="contact-log-modal-title" className="text-lg font-bold text-aviva-text">บันทึกการติดต่อ</h2>
                <p className="text-xs text-aviva-secondary mt-0.5">{crmLogLead.customer_name}</p>
              </div>
              <button onClick={() => setCrmLogLead(null)} aria-label="ปิด"><X size={20} className="text-aviva-secondary" /></button>
            </div>
            <div className="space-y-3">
              <div>
                <label htmlFor="crmform-channel" className="text-xs text-aviva-secondary mb-1 block">ช่องทาง</label>
                <div className="flex gap-2 flex-wrap">
                  {["Phone", "LINE", "TikTok", "Instagram", "Email", "Walk-in"].map(ch => (
                    <button key={ch} onClick={() => setCrmLogForm(f => ({ ...f, channel: ch }))}
                      className={clsx("px-3 py-1.5 rounded-full text-xs font-medium border transition-all",
                        crmLogForm.channel === ch ? "bg-aviva-gold text-aviva-bg border-aviva-gold" : "bg-aviva-bg text-aviva-secondary border-aviva-gold/10"
                      )}>{ch}</button>
                  ))}
                </div>
              </div>
              <div>
                <label htmlFor="crmform-callStatus" className="text-xs text-aviva-secondary mb-1 block">ผลการติดต่อ</label>
                <div className="grid grid-cols-2 gap-2">
                  {CALL_STATUSES.map(s => (
                    <button key={s} onClick={() => setCrmLogForm(f => ({ ...f, callStatus: s }))}
                      className={clsx("py-2 rounded-xl text-xs font-medium border transition-all",
                        crmLogForm.callStatus === s ? "bg-aviva-gold text-aviva-bg border-aviva-gold" : "bg-aviva-bg text-aviva-secondary border-aviva-gold/10"
                      )}>{s}</button>
                  ))}
                </div>
                {CLOSING_CALL_STATUSES.includes(crmLogForm.callStatus) && (
                  <p className="mt-2 text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded-lg px-2.5 py-1.5 leading-relaxed">
                    ผลแบบนี้แปลว่าลูกค้ายังไม่ไปต่อในรอบนี้ — อย่าลืมตั้ง &ldquo;นัดติดตามครั้งถัดไป&rdquo; ให้ไกลขึ้น
                    {crmLogForm.callStatus === "ชะลอการตัดสินใจ" ? " (เช่น ปีหน้า)" : ""} หรือเคลียร์ออกจากคิวติดตาม
                  </p>
                )}
              </div>
              <div>
                <label htmlFor="crmform-log_note" className="text-xs text-aviva-secondary mb-1 block">หมายเหตุ</label>
                <textarea id="crmform-log_note" value={crmLogForm.note} onChange={e => setCrmLogForm(f => ({ ...f, note: e.target.value }))} rows={2}
                  placeholder="บันทึกรายละเอียด..."
                  className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2 text-sm text-aviva-text outline-none focus:border-aviva-gold/50 resize-none" />
              </div>
              <div>
                <label className="text-xs text-aviva-secondary mb-1 block">รูปภาพ (ไม่บังคับ · เลือกได้หลายรูป)</label>
                <MultiPhotoInput value={crmLogForm.photos} onChange={(photos) => setCrmLogForm(f => ({ ...f, photos }))} label="เลือกรูป" />
              </div>
              <button onClick={saveCrmLog} disabled={savingLog || !crmLogForm.callStatus}
                className="w-full bg-aviva-gold text-aviva-bg font-bold py-3 rounded-xl text-sm disabled:opacity-50">
                {savingLog ? (uploadingLogPhoto ? "กำลังอัพโหลดรูป..." : "กำลังบันทึก...") : "บันทึกการติดต่อ"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Lead Detail Modal */}
      {selectedLead && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70" onClick={() => setSelectedLead(null)} role="presentation">
          <div className="w-full max-w-lg bg-aviva-card rounded-t-3xl p-6 pb-10 max-h-[85vh] overflow-y-auto mb-14 space-y-4" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="lead-detail-modal-title">
            <div className="flex items-start justify-between">
              <div>
                <div className="flex items-center gap-2">
                  {selectedLead.lead_code && (
                    <span className="text-[10px] font-bold text-aviva-gold bg-aviva-gold/10 px-2 py-0.5 rounded-md border border-aviva-gold/20">{selectedLead.lead_code}</span>
                  )}
                  <h2 id="lead-detail-modal-title" className="text-lg font-bold text-aviva-text">{selectedLead.customer_name}</h2>
                </div>
                <p className="text-xs text-aviva-secondary mt-0.5">{phoneDisplay(selectedLead.phone)} · {selectedLead.source}</p>
                <p className="text-[11px] text-aviva-gold mt-0.5">👤 เซลล์ผู้ดูแล: {selectedLead.assigned_to || "ยังไม่ระบุ"}</p>
              </div>
              <button onClick={() => setSelectedLead(null)} aria-label="ปิด"><X size={20} className="text-aviva-secondary" /></button>
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs">
              {/* ขั้นตอนงานรับจอง 7 ขั้น — โชว์เมื่อลูกค้าจองแล้ว เพื่อให้รู้ว่าต้องทำอะไรต่อ */}
              {BOOKING_FLOW_STATUSES.includes(selectedLead.status) && (
                <BookingFlowCard
                  leadId={selectedLead.id}
                  customerName={selectedLead.customer_name}
                  salePrice={Number(selectedLead.contract_price ?? selectedLead.budget ?? 0)}
                  onPrintBooking={() => printBookingLetter(selectedLead)}
                  onChanged={() => fetchLeads(dateStart, dateEnd, leadsLimit)}
                />
              )}
              {(selectedLead.visit_date || selectedLead.created_at) && (
                <div className="bg-blue-500/10 border border-blue-500/20 rounded-xl p-3 col-span-2">
                  <p className="text-blue-400 text-[10px] font-semibold">📅 วันที่เยี่ยมชม / ติดต่อ</p>
                  {selectedLead.visit_date ? (
                    <p className="text-aviva-text font-semibold mt-0.5">
                      {new Date(selectedLead.visit_date).toLocaleDateString("th-TH", { day: "numeric", month: "long", year: "numeric" })}
                      {selectedLead.visit_time ? ` เวลา ${selectedLead.visit_time} น.` : ""}
                    </p>
                  ) : (
                    <p className="text-aviva-text font-semibold mt-0.5">
                      {new Date(selectedLead.created_at!).toLocaleDateString("th-TH", { day: "numeric", month: "long", year: "numeric" })}
                      <span className="text-aviva-secondary/60 text-[9px] font-normal"> (วันที่บันทึกข้อมูล)</span>
                    </p>
                  )}
                  {selectedLead.reported_by && (
                    <p className="text-aviva-secondary text-[9px] mt-1">บันทึกโดย {selectedLead.reported_by}</p>
                  )}
                </div>
              )}
              <div className="bg-aviva-bg rounded-xl p-3">
                <p className="text-aviva-secondary">สถานะ</p>
                <p className="text-aviva-text font-semibold mt-0.5">{STATUS_TH[selectedLead.status] ?? selectedLead.status}</p>
              </div>
              <div className="bg-aviva-bg rounded-xl p-3">
                <p className="text-aviva-secondary">งบประมาณ</p>
                <p className="text-aviva-gold font-semibold mt-0.5">{formatBudget(selectedLead.budget)}</p>
              </div>
              {selectedLead.plot_number && (
                <div className="bg-aviva-bg rounded-xl p-3">
                  <p className="text-aviva-secondary">แปลงที่</p>
                  <p className="text-aviva-text font-semibold mt-0.5">{selectedLead.plot_number}</p>
                </div>
              )}
              {selectedLead.financing_type && selectedLead.financing_type !== "ไม่ระบุ" && (
                <div className="bg-aviva-bg rounded-xl p-3">
                  <p className="text-aviva-secondary">รูปแบบชำระ</p>
                  <p className="text-aviva-text font-semibold mt-0.5">{selectedLead.financing_type}</p>
                </div>
              )}
              {selectedLead.next_follow_up_date && (
                <div className="bg-aviva-bg rounded-xl p-3 col-span-2">
                  <p className="text-aviva-secondary">นัดติดตาม</p>
                  <p className="text-aviva-text font-semibold mt-0.5">{new Date(selectedLead.next_follow_up_date).toLocaleDateString("th-TH", { day: "numeric", month: "long", year: "numeric" })}</p>
                </div>
              )}
              {selectedLead.loan_approved_date && (
                <div className="bg-green-500/10 border border-green-500/20 rounded-xl p-3 col-span-2">
                  <p className="text-green-400 text-[10px] font-semibold">🏦 กู้ผ่านแล้ว</p>
                  <p className="text-aviva-text font-semibold mt-0.5">{new Date(selectedLead.loan_approved_date).toLocaleDateString("th-TH", { day: "numeric", month: "long", year: "numeric" })}</p>
                </div>
              )}
              <LoanApplications
                leadId={selectedLead.id}
                defaultAmount={selectedLead.contract_price ?? selectedLead.budget}
                onApproved={async () => {
                  await supabase.from("leads").update({ loan_approved_date: thaiDateStr() }).eq("id", selectedLead.id);
                  setToast({ msg: `🏦 บันทึกอนุมัติสินเชื่อแล้ว — ${selectedLead.customer_name}`, type: "success" });
                  fetchLeads(dateStart, dateEnd, leadsLimit);
                }}
              />
              {["Contract", "Loan Approved", "Closed Deal"].includes(selectedLead.status) && (
                <TransferChecklist leadId={selectedLead.id} />
              )}
              {selectedLead.status === "Closed Deal" && (
                <div className={`rounded-xl p-3 border col-span-2 ${editUnlocked(selectedLead) ? "bg-amber-500/10 border-amber-500/30" : "bg-aviva-bg border-aviva-gold/10"}`}>
                  <p className="text-xs font-bold text-aviva-text flex items-center gap-1.5 mb-1">
                    {editUnlocked(selectedLead) ? "🔓 ปลดล็อกให้แก้ไขอยู่" : "🔒 ลูกค้าโอนแล้ว — ฝ่ายขายแก้ไขไม่ได้"}
                  </p>
                  {editUnlocked(selectedLead) ? (
                    <p className="text-[11px] text-amber-300 leading-relaxed">
                      {selectedLead.assigned_to || "เจ้าของลูกค้า"} แก้ไขรายนี้ได้ถึง {new Date(selectedLead.edit_unlocked_until! + "T00:00:00").toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" })}
                      {selectedLead.edit_unlock_by ? ` · อนุญาตโดย ${selectedLead.edit_unlock_by}` : ""}
                      {selectedLead.edit_unlock_note ? ` · ${selectedLead.edit_unlock_note}` : ""}
                      {" "}· ถึงวันนั้นระบบล็อกกลับเอง
                    </p>
                  ) : null}
                  {editUnlocked(selectedLead) ? (
                    <p className="text-[11px] text-amber-200/90 leading-relaxed mt-1">
                      ช่วงนี้แก้ได้<b>ทุกส่วน รวมการเปลี่ยนสถานะ</b> (v8.08) — ใช้จัดใบที่เป็นลูกค้ารายเดียวกันให้ถูก
                      · ทุกการแก้และการเปลี่ยนสถานะถูกบันทึกร่องรอยไว้ · <b>การรวมใบซ้ำยังเป็นของผู้บริหาร</b> เจอคู่ซ้ำให้แจ้งมา
                    </p>
                  ) : (
                    <p className="text-[11px] text-aviva-secondary leading-relaxed">
                      กันแก้ยอดขายที่ปิดไปแล้ว · ถ้าต้องแก้ ให้กด &ldquo;ขอแก้ไขข้อมูลลูกค้ารายนี้&rdquo; ด้านล่าง ผู้บริหารจะเปิดสิทธิ์เฉพาะส่วนที่จำเป็นพร้อมกำหนดเวลา แก้เสร็จแล้วส่งกลับให้ตรวจ
                    </p>
                  )}
                  {user?.isManager && (
                    <div className="flex gap-2 mt-2">
                      <button onClick={async () => {
                        const days = 7;
                        // วันหมดอายุ = วันนี้ (เวลาไทย = UTC+7) + 7 วัน
                        const until = new Date(Date.now() + 7 * 3600_000 + days * 24 * 3600_000).toISOString().slice(0, 10);
                        const note = window.prompt("เหตุผลที่ปลดล็อก (เช่น อ้างอิงคำสั่งงานใบไหน)", selectedLead.edit_unlock_note ?? "กรอกข้อมูลการขายที่ยังขาด");
                        if (note === null) return;
                        const { error } = await supabase.from("leads").update({
                          edit_unlocked_until: until,
                          edit_unlock_by: user?.full_name ?? user?.email ?? null,
                          edit_unlock_note: note.trim() || null,
                        }).eq("id", selectedLead.id);
                        if (error) { setToast({ msg: thaiDbError(error, "ปลดล็อก"), type: "error" }); return; }
                        await logTransferredLeadAudit("unlock_edit",
                          `ปลดล็อกให้ฝ่ายขายแก้ไข ${selectedLead.customer_name}${selectedLead.plot_number ? ` (แปลง ${selectedLead.plot_number})` : ""} ถึง ${until}${note.trim() ? ` — ${note.trim()}` : ""}`,
                          selectedLead.id, user);
                        setSelectedLead({ ...selectedLead, edit_unlocked_until: until, edit_unlock_by: user?.full_name ?? user?.email ?? null, edit_unlock_note: note.trim() || null });
                        const r = rtRangeRef.current; fetchLeads(r.start, r.end, r.limit);
                        setToast({ msg: `ปลดล็อกให้แก้ไขได้ ${days} วัน — ถึงวันนั้นล็อกกลับเอง`, type: "success" });
                      }} className="flex-1 py-2 text-[11px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/30 rounded-lg active:scale-95">
                        {editUnlocked(selectedLead) ? "ต่ออายุอีก 7 วัน" : "ปลดล็อกให้ฝ่ายขายแก้ไข 7 วัน"}
                      </button>
                      {editUnlocked(selectedLead) && (
                        <button onClick={async () => {
                          const { error } = await supabase.from("leads").update({ edit_unlocked_until: null }).eq("id", selectedLead.id);
                          if (error) { setToast({ msg: thaiDbError(error, "ล็อกกลับ"), type: "error" }); return; }
                          await logTransferredLeadAudit("relock_edit",
                            `ล็อกกลับ ${selectedLead.customer_name}${selectedLead.plot_number ? ` (แปลง ${selectedLead.plot_number})` : ""} ก่อนครบกำหนด`,
                            selectedLead.id, user);
                          setSelectedLead({ ...selectedLead, edit_unlocked_until: null });
                          const r = rtRangeRef.current; fetchLeads(r.start, r.end, r.limit);
                          setToast({ msg: "ล็อกกลับแล้ว", type: "success" });
                        }} className="flex-1 py-2 text-[11px] font-medium bg-aviva-card text-aviva-secondary border border-aviva-gold/15 rounded-lg active:scale-95">
                          ล็อกกลับทันที
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
              <LeadEditRequestCard
                lead={selectedLead}
                requests={editReqs.filter((r) => r.lead_id === selectedLead.id)}
                onOpenEdit={() => openEdit(selectedLead, { stopPropagation: () => {} } as React.MouseEvent)}
                onChanged={() => fetchEditRequests()}
                notify={(msg, type) => setToast({ msg, type })}
              />
              {!selectedLead.duplicate_of && (
                <div className="bg-aviva-bg rounded-xl p-3 border border-orange-500/20 col-span-2">
                  <p className="text-xs font-bold text-orange-300 mb-1">👥 ลูกค้ารายนี้ซ้ำกับใบอื่น?</p>
                  {pendingMerges[selectedLead.id] ? (
                    <p className="text-[11px] text-aviva-secondary leading-relaxed">
                      ⏳ ส่งคำขอรวมเข้า {pendingMerges[selectedLead.id].primaryCode} แล้ว — รอผู้บริหารอนุมัติ
                    </p>
                  ) : (
                    <>
                      <p className="text-[11px] text-aviva-secondary mb-2 leading-relaxed">
                        ใส่รหัส <b>ใบตัวจริง</b> ที่จะเก็บไว้ — ใบนี้ ({selectedLead.lead_code}) จะถูกระบุว่าเป็น &quot;ลูกค้าซ้ำ&quot;
                        {user?.isManager ? "" : " หลังผู้บริหารอนุมัติ"} · ข้อมูลไม่ถูกลบ แยกกลับได้
                      </p>
                      <input
                        value={mergeDraft.leadId === selectedLead.id ? mergeDraft.code : ""}
                        onChange={(e) => setMergeDraft({ leadId: selectedLead.id, code: e.target.value, reason: mergeDraft.leadId === selectedLead.id ? mergeDraft.reason : "" })}
                        placeholder="รหัสใบตัวจริง เช่น CRM-0474 หรือ 474"
                        className="w-full bg-aviva-card border border-aviva-gold/20 rounded-lg px-3 py-2 text-[12px] text-aviva-text" />
                      <input
                        value={mergeDraft.leadId === selectedLead.id ? mergeDraft.reason : ""}
                        onChange={(e) => setMergeDraft({ leadId: selectedLead.id, code: mergeDraft.leadId === selectedLead.id ? mergeDraft.code : "", reason: e.target.value })}
                        placeholder="เหตุผล เช่น เบอร์เดียวกัน / ทักเพจก่อนมาโครงการ"
                        className="w-full mt-2 bg-aviva-card border border-aviva-gold/20 rounded-lg px-3 py-2 text-[12px] text-aviva-text" />
                      <button
                        disabled={merging === selectedLead.id}
                        onClick={async () => {
                          const code = mergeDraft.leadId === selectedLead.id ? mergeDraft.code : "";
                          const digits = code.replace(/\D/g, "");
                          const target = digits
                            ? allLeads.find((l) => Number((l.lead_code ?? "").replace(/\D/g, "")) === Number(digits))
                            : undefined;
                          if (!target) { setToast({ msg: "ไม่พบรหัสลูกค้านี้ — ตรวจรหัสอีกครั้ง", type: "error" }); return; }
                          await submitMerge(selectedLead.id, target.id, mergeDraft.reason);
                          setMergeDraft({ leadId: "", code: "", reason: "" });
                          setSelectedLead(null);
                        }}
                        className="w-full mt-2 py-2 text-[12px] font-semibold bg-orange-500/10 text-orange-300 border border-orange-500/30 rounded-lg active:scale-95 disabled:opacity-50">
                        {user?.isManager ? "รวมใบนี้เป็นลูกค้าซ้ำ" : "ขอรวมใบซ้ำ (ส่งผู้บริหารอนุมัติ)"}
                      </button>
                    </>
                  )}
                </div>
              )}
              {selectedLead.portal_token && (
                <div className="bg-aviva-bg rounded-xl p-3 border border-aviva-gold/10 col-span-2">
                  <p className="text-xs font-bold text-aviva-text flex items-center gap-1.5 mb-2">
                    <Send size={12} className="text-aviva-gold" /> ลิงก์สถานะสำหรับลูกค้า
                  </p>
                  <div className="flex gap-2">
                    <button onClick={() => {
                      const url = `${window.location.origin}/customer/${selectedLead.portal_token}`;
                      navigator.clipboard?.writeText(url);
                      setToast({ msg: "คัดลอกลิงก์แล้ว", type: "success" });
                    }} className="flex-1 py-2 text-[11px] font-medium bg-aviva-card text-aviva-secondary border border-aviva-gold/15 rounded-lg active:scale-95">
                      คัดลอกลิงก์
                    </button>
                    <button onClick={() => {
                      const url = `${window.location.origin}/customer/${selectedLead.portal_token}`;
                      const msg = `ติดตามสถานะบ้านโครงการ AVIVA Private ของคุณ${selectedLead.customer_name} ได้ที่: ${url}`;
                      window.open(`https://line.me/R/msg/text/?${encodeURIComponent(msg)}`, "_blank");
                    }} className="flex-1 py-2 text-[11px] font-bold bg-green-500/15 text-green-400 border border-green-500/30 rounded-lg active:scale-95">
                      ส่งผ่าน LINE
                    </button>
                  </div>
                  {/* ลิงก์นี้เปิดดูชื่อ/แปลง/ราคา/งวดผ่อนได้โดยไม่ต้องล็อกอิน และไม่มีวันหมดอายุ
                      ถ้าส่งผิดคนหรือลิงก์หลุด ต้องมีทางปิดของเดิม ไม่ใช่ปล่อยให้เปิดได้ตลอดไป */}
                  <button onClick={async () => {
                    if (!window.confirm(`ออกลิงก์ใหม่ให้ ${selectedLead.customer_name}?\n\nลิงก์เดิมที่เคยส่งไปจะใช้ไม่ได้ทันที — ใช้เมื่อส่งผิดคนหรือลิงก์หลุดไปถึงคนอื่น`)) return;
                    const fresh = crypto.randomUUID();
                    const { error } = await supabase.from("leads").update({ portal_token: fresh }).eq("id", selectedLead.id);
                    if (error) { setToast({ msg: thaiDbError(error, "ออกลิงก์ใหม่"), type: "error" }); return; }
                    setSelectedLead({ ...selectedLead, portal_token: fresh });
                    const r = rtRangeRef.current; fetchLeads(r.start, r.end, r.limit);
                    setToast({ msg: "ออกลิงก์ใหม่แล้ว — ลิงก์เดิมใช้ไม่ได้อีก กรุณาส่งลิงก์ใหม่ให้ลูกค้า", type: "success" });
                  }} className="w-full mt-2 py-2 text-[11px] font-medium bg-red-500/10 text-red-400 border border-red-500/25 rounded-lg active:scale-95">
                    ออกลิงก์ใหม่ (ลิงก์เดิมใช้ไม่ได้)
                  </button>
                </div>
              )}
              {selectedLead.booking_date && (
                <div className="bg-yellow-500/10 border border-yellow-500/20 rounded-xl p-3">
                  <p className="text-yellow-400 text-[10px] font-semibold">📌 จองเมื่อ</p>
                  <p className="text-aviva-text font-semibold mt-0.5">{new Date(selectedLead.booking_date).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" })}</p>
                  {selectedLead.booking_by && <p className="text-[9px] text-aviva-secondary mt-0.5">โดย {selectedLead.booking_by}</p>}
                </div>
              )}
              {selectedLead.contract_signed_date && (
                <div className="bg-blue-500/10 border border-blue-500/20 rounded-xl p-3">
                  <p className="text-blue-400 text-[10px] font-semibold">📝 ทำสัญญาเมื่อ</p>
                  <p className="text-aviva-text font-semibold mt-0.5">{new Date(selectedLead.contract_signed_date).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" })}</p>
                </div>
              )}
              {selectedLead.transfer_date && (
                <div className="bg-green-500/10 border border-green-500/20 rounded-xl p-3">
                  <p className="text-green-400 text-[10px] font-semibold">🏆 โอนเมื่อ</p>
                  <p className="text-aviva-text font-semibold mt-0.5">{new Date(selectedLead.transfer_date).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" })}</p>
                  {selectedLead.transfer_by && <p className="text-[9px] text-aviva-secondary mt-0.5">โดย {selectedLead.transfer_by}</p>}
                </div>
              )}
              {selectedLead.notes && (
                <div className="bg-aviva-bg rounded-xl p-3 col-span-2">
                  <p className="text-aviva-secondary">หมายเหตุ</p>
                  <p className="text-aviva-text mt-0.5 leading-relaxed">{selectedLead.notes}</p>
                </div>
              )}
              {(selectedLead.contact_address || selectedLead.marital_status || selectedLead.age_range || selectedLead.occupation || selectedLead.current_residence || selectedLead.product_interest || selectedLead.room_requirement || selectedLead.visit_reason || selectedLead.competitor_projects || selectedLead.budget_range || selectedLead.monthly_payment_range || selectedLead.probability) && (
                <div className="bg-aviva-bg rounded-xl p-3 col-span-2 space-y-2">
                  <p className="text-aviva-secondary text-[11px] font-semibold">ข้อมูลโปรไฟล์ลูกค้า</p>
                  <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
                    {([
                      ["ที่อยู่ติดต่อ", selectedLead.contact_address],
                      ["สถานภาพ", selectedLead.marital_status],
                      ["อายุ", selectedLead.age_range],
                      ["อาชีพ", selectedLead.occupation],
                      ["ที่อยู่ปัจจุบัน", selectedLead.current_residence],
                      ["สินค้าที่สนใจ", selectedLead.product_interest],
                      ["จำนวนฟังก์ชัน", selectedLead.room_requirement],
                      ["เหตุผลที่เข้าชม", selectedLead.visit_reason],
                      ["โครงการเปรียบเทียบ", selectedLead.competitor_projects],
                      ["งบ (ช่วง)", selectedLead.budget_range],
                      ["ผ่อน/เดือน", selectedLead.monthly_payment_range],
                      ["Probability", selectedLead.probability],
                    ] as [string, string | null | undefined][]).filter(([, v]) => v).map(([label, v]) => (
                      <div key={label} className="min-w-0">
                        <span className="text-[10px] text-aviva-secondary/70">{label}: </span>
                        <span className="text-[11px] text-aviva-text font-medium break-words">{v}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Timeline เส้นทางลูกค้า — ดูระยะเวลาแต่ละขั้นเพื่อประเมินความเร็วการทำงาน */}
            {(() => {
              const fmt = (d: string) => new Date(d).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" });
              const steps = ([
                { label: "เริ่มดูแล / เยี่ยมชม", date: selectedLead.visit_date ?? selectedLead.created_at ?? selectedLead.created_at_default ?? null, icon: "📍" },
                { label: "จอง", date: selectedLead.booking_date ?? null, icon: "📌" },
                { label: "ทำสัญญา", date: selectedLead.contract_signed_date ?? null, icon: "📝" },
                { label: "อนุมัติสินเชื่อ", date: selectedLead.loan_approved_date ?? null, icon: "🏦" },
                { label: "โอนกรรมสิทธิ์", date: selectedLead.transfer_date ?? null, icon: "🏆" },
              ].filter(s => s.date) as { label: string; date: string; icon: string }[]);
              if (steps.length < 1) return null;
              const daysBetween = (a: string, b: string) => Math.round((new Date(b).getTime() - new Date(a).getTime()) / 86400000);
              return (
                <div className="bg-aviva-bg rounded-xl p-3 border border-aviva-gold/10">
                  <p className="text-xs font-semibold text-aviva-gold mb-2">🕒 Timeline เส้นทางลูกค้า</p>
                  <div>
                    {steps.map((s, i) => {
                      const gap = i > 0 ? daysBetween(steps[i - 1].date, s.date) : null;
                      const slow = gap !== null && gap > 30;
                      return (
                        <div key={s.label} className="flex gap-2">
                          <div className="flex flex-col items-center">
                            <span className="text-sm leading-none">{s.icon}</span>
                            {i < steps.length - 1 && <span className="w-px flex-1 bg-aviva-gold/20 my-0.5" />}
                          </div>
                          <div className="flex-1 pb-3">
                            <p className="text-xs text-aviva-text font-medium">{s.label}</p>
                            <p className="text-[10px] text-aviva-secondary">{fmt(s.date)}</p>
                            {gap !== null && (
                              <span className={clsx("text-[9px] font-medium", slow ? "text-red-400" : "text-green-400")}>
                                +{gap} วันจากขั้นก่อน{slow ? " ⚠ ช้ากว่าปกติ" : ""}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {steps.length >= 2 && (
                    <p className="text-[10px] text-aviva-secondary/70 mt-1 pt-2 border-t border-aviva-gold/10">
                      รวม {daysBetween(steps[0].date, steps[steps.length - 1].date)} วัน ตั้งแต่เริ่มจนถึงขั้นล่าสุด
                    </p>
                  )}
                </div>
              );
            })()}

            {/* ประวัติการติดต่อ + ประวัติการอนุมัติ — ดึงมาตั้งแต่ก่อนแต่ไม่เคยแสดงบนหน้าจอ (v8.26) */}
            <div className="bg-aviva-bg rounded-xl p-3 border border-aviva-gold/10">
              <p className="text-xs font-semibold text-aviva-gold mb-2">📞 ประวัติการติดต่อ (10 ครั้งล่าสุด)</p>
              {loadingLogs ? (
                <p className="text-[11px] text-aviva-secondary">กำลังโหลด…</p>
              ) : leadLogs.length === 0 ? (
                <p className="text-[11px] text-aviva-secondary">ยังไม่มีบันทึกการติดต่อ</p>
              ) : (
                <div className="space-y-2">
                  {leadLogs.map((log) => (
                    <div key={log.id} className="border-b border-aviva-gold/10 pb-2 last:border-0 last:pb-0">
                      <p className="text-[11px] text-aviva-text font-medium">
                        {log.contact_channel}{log.call_status ? ` · ${log.call_status}` : ""}
                        <span className="text-[10px] text-aviva-secondary font-normal"> — {log.created_at ? new Date(log.created_at).toLocaleString("th-TH", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : ""}</span>
                      </p>
                      {log.call_note && <p className="text-[11px] text-aviva-secondary mt-0.5 whitespace-pre-wrap break-words">{log.call_note}</p>}
                      {log.photo_url && (
                        <a href={log.photo_url} target="_blank" rel="noopener noreferrer" className="text-[10px] text-aviva-gold underline">ดูรูปแนบ</a>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-aviva-bg rounded-xl p-3 border border-aviva-gold/10">
              <p className="text-xs font-semibold text-aviva-gold mb-2">✅ ประวัติการอนุมัติ</p>
              {loadingApprovals ? (
                <p className="text-[11px] text-aviva-secondary">กำลังโหลด…</p>
              ) : leadApprovals.length === 0 ? (
                <p className="text-[11px] text-aviva-secondary">ยังไม่มีรายการอนุมัติ</p>
              ) : (
                <div className="space-y-1.5">
                  {leadApprovals.map((a) => (
                    <div key={a.id} className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-[11px] text-aviva-text font-medium break-words">{a.workflow_type}{a.source_doc_index ? ` · ${a.source_doc_index}` : ""}</p>
                        <p className="text-[10px] text-aviva-secondary">
                          {a.created_at ? new Date(a.created_at).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" }) : ""}
                          {a.amount != null ? ` · ฿${Number(a.amount).toLocaleString("th-TH")}` : ""}
                        </p>
                      </div>
                      <span className={clsx("text-[10px] font-semibold shrink-0",
                        a.action_taken === "Approved" ? "text-green-400" : a.action_taken === "Rejected" ? "text-red-400" : "text-amber-400")}>
                        {a.action_taken === "Approved" ? "อนุมัติ" : a.action_taken === "Rejected" ? "ไม่อนุมัติ" : a.action_taken === "Pending" ? "รออนุมัติ" : a.action_taken}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Customer Installment Section */}
            {BOOKING_STATUSES.includes(selectedLead.status) && (
              <div>
                <div className="flex items-center justify-between mb-2">
                  <p className="text-xs font-semibold text-aviva-gold">ตารางชำระเงินลูกค้า</p>
                  {custInsts.length === 0 && !loadingCustInsts ? (
                    <button onClick={() => createDefaultCustInsts(selectedLead)}
                      className="text-[10px] text-aviva-gold border border-aviva-gold/30 px-2 py-0.5 rounded-lg">
                      สร้างตาราง
                    </button>
                  ) : custInsts.length > 0 ? (
                    <div className="flex items-center gap-1.5">
                      {!custInsts.some(i => i.status === "paid") && (
                        <button onClick={() => rebuildCustInsts(selectedLead)}
                          className="text-[10px] text-amber-300 border border-amber-500/30 px-2 py-0.5 rounded-lg">
                          ♻️ สร้างใหม่
                        </button>
                      )}
                      <button onClick={() => printInvoice(selectedLead, custInsts)}
                        className="text-[10px] text-aviva-gold border border-aviva-gold/30 px-2 py-0.5 rounded-lg">
                        🧾 พิมพ์ใบแจ้งหนี้
                      </button>
                    </div>
                  ) : null}
                </div>
                {loadingCustInsts ? (
                  <div className="h-8 rounded-xl bg-aviva-bg animate-pulse" />
                ) : custInsts.length > 0 ? (
                  <div className="space-y-2">
                    {custInsts.map(inst => (
                      <div key={inst.id} className={clsx("rounded-xl p-3 border", inst.status === 'paid' ? "bg-green-500/10 border-green-500/20" : "bg-aviva-bg border-aviva-gold/10")}>
                        <div className="flex items-center justify-between">
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-aviva-text">{inst.name}</p>
                            {inst.status === 'paid' || inst.status === 'pending_verify' ? (
                              <p className="text-[10px] text-aviva-secondary">฿{inst.amount.toLocaleString()}</p>
                            ) : (
                              <div className="flex items-center gap-1 mt-0.5">
                                <span className="text-[10px] text-aviva-secondary">฿</span>
                                <input
                                  type="text" inputMode="numeric"
                                  aria-label={`ยอดเงิน ${inst.name}`}
                                  placeholder={inst.amount.toLocaleString()}
                                  value={instEdit[inst.id]?.amount ?? ""}
                                  onChange={e => setInstEdit(prev => ({ ...prev, [inst.id]: { amount: e.target.value, due: prev[inst.id]?.due ?? (inst.due_date ?? "") } }))}
                                  className="w-24 bg-aviva-card border border-aviva-gold/20 rounded-lg px-2 py-0.5 text-[11px] text-aviva-text placeholder:text-aviva-secondary/50 outline-none focus:border-aviva-gold/50"
                                />
                              </div>
                            )}
                          </div>
                          <div className="text-right">
                            {inst.status === 'paid' ? (
                              <span className="text-[10px] text-green-400 font-semibold">รับแล้ว {inst.paid_date ? new Date(inst.paid_date).toLocaleDateString("th-TH", { day: "numeric", month: "short" }) : ""}</span>
                            ) : inst.status === 'pending_verify' ? (
                              <span className="text-[10px] text-amber-300 font-semibold">รอผู้ตรวจเงินเข้า</span>
                            ) : (
                              <div className="flex flex-col items-end gap-0.5">
                                <span className="text-[9px] text-aviva-secondary">ครบกำหนด</span>
                                <input
                                  type="date"
                                  aria-label={`วันครบกำหนด ${inst.name}`}
                                  value={instEdit[inst.id]?.due ?? (inst.due_date ?? "")}
                                  onChange={e => setInstEdit(prev => ({ ...prev, [inst.id]: { amount: prev[inst.id]?.amount ?? "", due: e.target.value } }))}
                                  className={clsx("w-28 bg-aviva-card border rounded-lg px-2 py-0.5 text-[10px] outline-none focus:border-aviva-gold/50",
                                    inst.status === 'overdue' ? "border-red-500/40 text-red-400" : "border-aviva-gold/20 text-aviva-text")}
                                />
                              </div>
                            )}
                          </div>
                        </div>
                        {(inst.status === 'pending' || inst.status === 'overdue') && (
                          <div className="flex items-center gap-2 mt-2 flex-wrap">
                            <input
                              type="text"
                              placeholder="เลขอ้างอิง..."
                              value={payRef[inst.id]?.ref ?? ""}
                              onChange={e => setPayRef(prev => ({ ...prev, [inst.id]: { ref: e.target.value, date: prev[inst.id]?.date ?? "" } }))}
                              className="w-28 bg-aviva-bg border border-aviva-gold/20 rounded-lg px-2 py-0.5 text-[10px] text-aviva-text placeholder:text-aviva-secondary/40 outline-none"
                            />
                            <input
                              type="date"
                              aria-label={`วันที่ลูกค้าโอน ${inst.name}`}
                              value={payRef[inst.id]?.date ?? ""}
                              onChange={e => setPayRef(prev => ({ ...prev, [inst.id]: { ref: prev[inst.id]?.ref ?? "", date: e.target.value } }))}
                              className="w-28 bg-aviva-bg border border-aviva-gold/20 rounded-lg px-2 py-0.5 text-[10px] text-aviva-text outline-none"
                            />
                            <label className={clsx("cursor-pointer text-[10px] border px-2 py-0.5 rounded-lg whitespace-nowrap flex items-center gap-1",
                              paySlip[inst.id] ? "text-green-400 border-green-500/30" : "text-aviva-secondary border-aviva-gold/20")}>
                              <Camera size={11} /> {paySlip[inst.id] ? "แนบสลิปแล้ว" : "แนบสลิป"}
                              <input type="file" accept="image/*,application/pdf" className="hidden"
                                onChange={e => { const f = e.target.files?.[0]; if (f) setPaySlip(prev => ({ ...prev, [inst.id]: f })); }} />
                            </label>
                            <button onClick={() => reportCustInstPaid(inst)} disabled={reportingId === inst.id}
                              className="text-[10px] text-aviva-gold border border-aviva-gold/30 px-2 py-0.5 rounded-lg whitespace-nowrap disabled:opacity-50">
                              {reportingId === inst.id ? "กำลังส่ง..." : "แจ้งรับเงิน"}
                            </button>
                            {instEdit[inst.id] && (
                              <button onClick={() => saveCustInst(inst)}
                                className="text-[10px] font-bold text-aviva-bg bg-aviva-gold px-2 py-0.5 rounded-lg whitespace-nowrap">
                                บันทึกยอด
                              </button>
                            )}
                          </div>
                        )}
                        {inst.status === 'pending_verify' && (
                          <p className="text-[10px] text-amber-300/80 mt-1.5">แจ้งรับเงินแล้ว รอผู้ตรวจเงินเข้ายืนยันในหน้าอนุมัติ ระบบจะลงบัญชีให้หลังยืนยัน</p>
                        )}
                      </div>
                    ))}
                    {(() => {
                      const total = custInsts.reduce((a, i) => a + (Number(i.amount) || 0), 0);
                      const price = Number(selectedLead.contract_price) || 0;
                      const diff = price - total;
                      return (
                        <div className="rounded-xl p-2.5 bg-aviva-bg border border-aviva-gold/10">
                          <p className="text-[11px] text-aviva-text">
                            รวมทุกงวด <span className="font-bold">฿{total.toLocaleString("th-TH")}</span>
                            {price > 0 && <span className="text-aviva-secondary"> · ราคาขาย ฿{price.toLocaleString("th-TH")}</span>}
                          </p>
                          {price > 0 && diff !== 0 && (
                            <p className="text-[10px] text-amber-400 mt-0.5">
                              ⚠️ ยอดรวมต่างจากราคาขาย ฿{Math.abs(diff).toLocaleString("th-TH")} — ถ้าเป็นส่วนลด/โปรโมชั่นที่ตกลงไว้ก็ถูกแล้ว ถ้าไม่ใช่ให้แก้ยอดงวดให้ตรง
                            </p>
                          )}
                          {price === 0 && (
                            <p className="text-[10px] text-amber-400 mt-0.5">
                              ⚠️ ลูกค้ารายนี้ยังไม่มี &quot;ราคาขายที่ตกลง&quot; — กรอกยอดแต่ละงวดได้เลย แต่ควรใส่ราคาขายด้วย ไม่งั้นรายงานยอดขายจะไม่นับรายนี้
                            </p>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                ) : null}
              </div>
            )}

            {/* เอกสารแนบ Lead */}
            <div>
              <AttachDocButton entityType="lead" entityId={selectedLead.id} attachedBy={user?.full_name ?? ""} />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => { setCrmLogLead(selectedLead); setSelectedLead(null); }}
                className="flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl text-xs font-medium border bg-aviva-bg text-aviva-secondary border-aviva-gold/20 hover:border-aviva-gold/50">
                <PhoneCall size={12} /> บันทึกการติดต่อ
              </button>
              <button onClick={() => { setEditingLead(selectedLead); setForm({ customer_name: selectedLead.customer_name, assigned_to: selectedLead.assigned_to ?? "", phone: selectedLead.phone, email: selectedLead.email ?? "", contact_channel: selectedLead.contact_channel ?? "", contact_handle: selectedLead.contact_handle ?? "", budget: String(selectedLead.budget), source: selectedLead.source, status: selectedLead.status, notes: selectedLead.notes, plot_number: selectedLead.plot_number ? String(selectedLead.plot_number) : "", next_follow_up_date: selectedLead.next_follow_up_date ?? "", financing_type: selectedLead.financing_type ?? "ไม่ระบุ", urgency: selectedLead.urgency ?? "ปกติ", delivery_date: selectedLead.delivery_date ?? "", transfer_appointment_date: selectedLead.transfer_appointment_date ?? "", contract_price: selectedLead.contract_price ? String(selectedLead.contract_price) : "", booking_deposit: selectedLead.booking_deposit != null ? String(selectedLead.booking_deposit) : "", contract_signed_date: selectedLead.contract_signed_date ?? "", loan_approved_date: selectedLead.loan_approved_date ?? "", booking_date: selectedLead.booking_date ?? "", transfer_date: selectedLead.transfer_date ?? "", contact_address: selectedLead.contact_address ?? "", marital_status: selectedLead.marital_status ?? "", age_range: selectedLead.age_range ?? "", occupation: selectedLead.occupation ?? "", current_residence: selectedLead.current_residence ?? "", product_interest: selectedLead.product_interest ?? "", room_requirement: selectedLead.room_requirement ?? "", visit_reason: selectedLead.visit_reason ?? "", competitor_projects: selectedLead.competitor_projects ?? "", budget_range: selectedLead.budget_range ?? "", monthly_payment_range: selectedLead.monthly_payment_range ?? "", probability: selectedLead.probability ?? "", addr_detail: selectedLead.addr_detail ?? "", addr_province: selectedLead.addr_province ?? "", addr_amphoe: selectedLead.addr_amphoe ?? "", addr_tambon: selectedLead.addr_tambon ?? "", addr_zipcode: selectedLead.addr_zipcode ?? "", visit_date: selectedLead.visit_date ?? "", visit_time: selectedLead.visit_time ?? "", reported_by: selectedLead.reported_by ?? "", reported_at: selectedLead.reported_at ?? "" }); setShowModal(true); setSelectedLead(null); }}
                className="flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl text-xs font-medium border bg-aviva-bg text-aviva-secondary border-aviva-gold/20 hover:border-aviva-gold/50">
                <Pencil size={12} /> แก้ไข
              </button>
              <button onClick={() => { printQuote(selectedLead); }}
                className="flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl text-xs font-medium border bg-aviva-gold/10 text-aviva-gold border-aviva-gold/30">
                <Printer size={12} /> ใบเสนอราคา
              </button>
              {BOOKING_STATUSES.includes(selectedLead.status) && (
                <button onClick={() => { printBookingLetter(selectedLead); }}
                  className="flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl text-xs font-medium border bg-orange-500/10 text-orange-400 border-orange-500/20">
                  <FileText size={12} /> ใบจอง
                </button>
              )}
              {(selectedLead.status === "Booking" || selectedLead.status === "Closed Deal") && (
                <button onClick={() => { printContract(selectedLead); }}
                  className="flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl text-xs font-medium border bg-purple-500/10 text-purple-400 border-purple-500/20">
                  <FileText size={12} /> สัญญาซื้อขาย
                </button>
              )}
            </div>

            <Link href={`/documents/generate?lead=${selectedLead.id}${selectedLead.plot_number ? `&plot=${selectedLead.plot_number}` : ""}`}
              className="flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl text-xs font-bold border bg-aviva-gold/15 text-aviva-gold border-aviva-gold/30 active:scale-95">
              <FileText size={13} /> สร้างเอกสาร (ใบเสนอราคา / จอง / สัญญา)
            </Link>

            <p className="text-xs text-aviva-secondary">เปลี่ยนสถานะ:</p>
            <div className="grid grid-cols-2 gap-2">
              {crmStages.map((stage) => (
                <button key={stage} onClick={() => handleUpdateStatus(selectedLead, stage)}
                  className={clsx("py-2.5 px-3 rounded-xl text-xs font-medium border transition-all",
                    selectedLead.status === stage ? "bg-aviva-gold text-aviva-bg border-aviva-gold" : "bg-aviva-bg text-aviva-secondary border-aviva-gold/10"
                  )}>
                  {STATUS_TH[stage] ?? stage}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      {toast && <Toast message={toast.msg} type={toast.type} onClose={() => setToast(null)} />}

      {/* Add / Edit Lead Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70" onClick={requestCloseModal} role="presentation">
          <div className="w-full max-w-lg bg-aviva-card rounded-t-3xl p-6 pb-10 max-h-[88vh] overflow-y-auto mb-14" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="lead-edit-modal-title">
            <div className="flex items-center justify-between mb-4">
              <h2 id="lead-edit-modal-title" className="text-lg font-bold text-aviva-text">{editingLead ? "แก้ไขข้อมูลลูกค้า" : "เพิ่มลูกค้าใหม่"}</h2>
              <button onClick={requestCloseModal} aria-label="ปิด"><X size={20} className="text-aviva-secondary" /></button>
            </div>

            {editingReq && (
              <div className="mb-4 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 py-2.5">
                <p className="text-[11px] font-bold text-sky-300">📝 แก้ไขตามคำขอที่ผู้บริหารอนุมัติ</p>
                <p className="text-[11px] text-aviva-text mt-0.5 leading-relaxed">
                  ส่วนที่แก้ได้: <b>{groupLabels(editingReq.allowed_groups)}</b> · ถึง {thaiDateTimeLabel(editingReq.edit_until)}
                  {editingLead?.status === "Closed Deal" && !editUnlocked(editingLead) ? " · ช่องนอกส่วนนี้จะบันทึกไม่ได้" : ""}
                  <br />แก้เสร็จแล้วกลับไปกด &ldquo;ส่งให้ผู้บริหารตรวจ&rdquo; ในหน้ารายละเอียดลูกค้า
                </p>
              </div>
            )}

            {dupLead && (
              <div className="mb-4 rounded-xl border border-orange-500/30 bg-orange-500/10 px-3 py-2.5">
                <p className="text-[11px] font-bold text-orange-400">⚠ เบอร์นี้มีในระบบแล้ว</p>
                <p className="text-[11px] text-aviva-text mt-0.5">
                  {dupLead.customer_name} · ดูแลโดย <span className="font-semibold">{dupLead.assigned_to || "ยังไม่ระบุ"}</span>
                  {dupLead.lead_code ? ` (${dupLead.lead_code})` : ""}
                </p>
                <p className="text-[10px] text-aviva-secondary/80 mt-0.5">ตรวจสอบก่อนบันทึก เพื่อเลี่ยงการเพิ่มลูกค้าซ้ำ</p>
              </div>
            )}
            {similarLeads.length > 0 && (
              <div className="mb-4 rounded-xl border border-orange-500/30 bg-orange-500/10 px-3 py-2.5">
                <p className="text-[11px] font-bold text-orange-400">⚠ ชื่อนี้ใกล้เคียงลูกค้าที่มีอยู่แล้ว {similarLeads.length} ราย</p>
                {similarLeads.map((l) => (
                  <p key={l.id} className="text-[11px] text-aviva-text mt-0.5">
                    {l.lead_code} · {l.customer_name} · ดูแลโดย <span className="font-semibold">{l.assigned_to || "ยังไม่ระบุ"}</span>
                  </p>
                ))}
                <p className="text-[10px] text-aviva-secondary/80 mt-0.5">ถ้าเป็นคนเดียวกัน ให้เปิดใบเดิมแล้วแก้ไขแทนการเพิ่มใหม่</p>
              </div>
            )}

            <div className="space-y-5">
              {/* หมวด 1 — ข้อมูลลูกค้า */}
              <div className="space-y-3">
                <p className="text-[11px] font-bold text-aviva-gold uppercase tracking-wide">1 · ข้อมูลลูกค้า</p>
                <div>
                  <label htmlFor="crmform-customer_name" className="text-xs text-aviva-secondary mb-1 block">ชื่อ-นามสกุล <span className="text-red-400">*</span></label>
                  <input id="crmform-customer_name" type="text" value={form.customer_name} onChange={e => setForm(p => ({ ...p, customer_name: e.target.value }))}
                    placeholder="เช่น น.ส.ศิริภัสสร ศรีกลาง"
                    className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="crmform-visit_date" className="text-xs text-aviva-secondary mb-1 block">วันที่เข้าชม</label>
                    <input id="crmform-visit_date" type="date" value={form.visit_date} onChange={e => setForm(p => ({ ...p, visit_date: e.target.value }))}
                      className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
                  </div>
                  <div>
                    <label htmlFor="crmform-visit_time" className="text-xs text-aviva-secondary mb-1 block">เวลาเข้าชม</label>
                    <input id="crmform-visit_time" type="time" value={form.visit_time} onChange={e => setForm(p => ({ ...p, visit_time: e.target.value }))}
                      className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
                  </div>
                </div>
                <div>
                  <label htmlFor="crmform-assigned_to" className="text-xs text-aviva-secondary mb-1 block">พนักงานขายที่ดูแล (รับผิดชอบ)</label>
                  <select id="crmform-assigned_to" value={form.assigned_to} onChange={e => setForm(p => ({ ...p, assigned_to: e.target.value }))}
                    className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50">
                    <option value="">— เลือกพนักงานขาย (เว้นว่างตอนสร้าง = ตั้งเป็นผู้บันทึก) —</option>
                    {form.assigned_to && !salesStaff.some(s => s.full_name === form.assigned_to) && (
                      <option value={form.assigned_to}>{form.assigned_to} (ข้อมูลเดิม)</option>
                    )}
                    {salesStaff.map(s => (
                      <option key={s.full_name} value={s.full_name}>{s.full_name}{s.nickname ? ` (${s.nickname})` : ""}</option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="crmform-phone" className="text-xs text-aviva-secondary mb-1 block">เบอร์โทร</label>
                    <input id="crmform-phone" type="tel" inputMode="numeric" maxLength={NO_PHONE_LABEL.length} value={form.phone ?? ""} onChange={e => setForm(p => ({ ...p, phone: formatPhone(e.target.value) }))}
                      placeholder="08x-xxx-xxxx"
                      className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
                    <p className="text-[10px] text-aviva-secondary/70 mt-1">ลูกค้าไม่ให้เบอร์ ให้เว้นว่างไว้ — ระบบจะบันทึกเป็น “{NO_PHONE_LABEL}” เอง ไม่ต้องใส่ 099-999-9999</p>
                  </div>
                  <div>
                    <label htmlFor="crmform-email" className="text-xs text-aviva-secondary mb-1 block">อีเมล</label>
                    <input id="crmform-email" type="email" value={form.email} onChange={e => setForm(p => ({ ...p, email: e.target.value }))}
                      placeholder="email@example.com"
                      className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
                  </div>
                </div>
                {/* ช่องทางติดต่อ — ลูกค้าออนไลน์เกือบครึ่งไม่ให้เบอร์ เดิมฝ่ายขายใส่ 099-999-9999
                    แล้วไม่มีใครรู้ว่าต้องไปทักที่ไหน ช่องนี้ทำให้คิวติดตามบอกได้ว่าต้องทำอะไร */}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="crmform-contact_channel" className="text-xs text-aviva-secondary mb-1 block">ติดต่อกลับทางไหน</label>
                    <select id="crmform-contact_channel" value={form.contact_channel}
                      onChange={e => setForm(p => ({ ...p, contact_channel: e.target.value }))}
                      className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50">
                      <option value="">— ยังไม่ระบุ —</option>
                      {CONTACT_CHANNELS.map(c => <option key={c.value} value={c.value}>{c.icon} {c.label}</option>)}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="crmform-contact_handle" className="text-xs text-aviva-secondary mb-1 block">ชื่อ/ไอดีในช่องทางนั้น</label>
                    <input id="crmform-contact_handle" type="text" value={form.contact_handle}
                      onChange={e => setForm(p => ({ ...p, contact_handle: e.target.value }))}
                      placeholder={CONTACT_CHANNELS.find(c => c.value === form.contact_channel)?.placeholder ?? "เลือกช่องทางก่อน"}
                      className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
                  </div>
                </div>
                {isPlaceholderPhone(form.phone) && (
                  <p className="text-[11px] text-amber-400 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2">
                    ⚠️ ลูกค้ารายนี้บันทึกว่า “{NO_PHONE_LABEL}” โทรไม่ได้ — กรุณาเลือกช่องทางติดต่อจริงด้านบน (Facebook / LINE / ฯลฯ) พร้อมกรอกชื่อผู้ติดต่อ ไม่งั้นคิวติดตามจะไม่รู้ว่าต้องไปทักที่ไหน
                  </p>
                )}
                <div>
                  <label htmlFor="crmform-addr_detail" className="text-xs text-aviva-secondary mb-1 block">ที่อยู่ที่ติดต่อได้ (บ้านเลขที่ / หมู่ / ซอย / ถนน)</label>
                  <input id="crmform-addr_detail" type="text" value={form.addr_detail} onChange={e => setForm(p => ({ ...p, addr_detail: e.target.value }))}
                    placeholder="เช่น 21/3 ม.7 ถ.มิตรภาพ"
                    className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
                  {form.contact_address && !form.addr_province && (
                    <p className="text-[10px] text-aviva-secondary/70 mt-1">ที่อยู่เดิม: {form.contact_address}</p>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="crmform-addr_province" className="text-xs text-aviva-secondary mb-1 block">จังหวัด</label>
                    <select id="crmform-addr_province" value={form.addr_province} onChange={e => setForm(p => ({ ...p, addr_province: e.target.value, addr_amphoe: "", addr_tambon: "", addr_zipcode: "" }))}
                      className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50">
                      <option value="">{geo ? "— เลือกจังหวัด —" : "กำลังโหลด..."}</option>
                      {geo && Object.keys(geo).sort((a, b) => a.localeCompare(b, "th")).map(pv => <option key={pv} value={pv}>{pv}</option>)}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="crmform-addr_amphoe" className="text-xs text-aviva-secondary mb-1 block">อำเภอ/เขต</label>
                    <select id="crmform-addr_amphoe" value={form.addr_amphoe} disabled={!form.addr_province}
                      onChange={e => setForm(p => ({ ...p, addr_amphoe: e.target.value, addr_tambon: "", addr_zipcode: "" }))}
                      className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50 disabled:opacity-50">
                      <option value="">— เลือกอำเภอ —</option>
                      {geo && form.addr_province && geo[form.addr_province] && Object.keys(geo[form.addr_province]).sort((a, b) => a.localeCompare(b, "th")).map(am => <option key={am} value={am}>{am}</option>)}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="crmform-addr_tambon" className="text-xs text-aviva-secondary mb-1 block">ตำบล/แขวง</label>
                    <select value={form.addr_tambon} disabled={!form.addr_amphoe}
                      onChange={e => { const tb = e.target.value; const zip = (geo && form.addr_province && form.addr_amphoe) ? (geo[form.addr_province]?.[form.addr_amphoe]?.[tb] ?? "") : ""; setForm(p => ({ ...p, addr_tambon: tb, addr_zipcode: zip })); }}
                      className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50 disabled:opacity-50">
                      <option value="">— เลือกตำบล —</option>
                      {geo && form.addr_province && form.addr_amphoe && geo[form.addr_province]?.[form.addr_amphoe] && Object.keys(geo[form.addr_province][form.addr_amphoe]).sort((a, b) => a.localeCompare(b, "th")).map(tb => <option key={tb} value={tb}>{tb}</option>)}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="crmform-addr_zipcode" className="text-xs text-aviva-secondary mb-1 block">รหัสไปรษณีย์</label>
                    <input id="crmform-addr_zipcode" type="tel" inputMode="numeric" maxLength={5} value={form.addr_zipcode}
                      onChange={e => setForm(p => ({ ...p, addr_zipcode: e.target.value.replace(/\D/g, "").slice(0, 5) }))}
                      placeholder="อัตโนมัติ"
                      className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3 items-start">
                  <SelectWithOther label="สถานภาพ" value={form.marital_status} options={OPT_MARITAL} onChange={v => setForm(p => ({ ...p, marital_status: v }))} />
                  <SelectWithOther label="อายุ" value={form.age_range} options={OPT_AGE} onChange={v => setForm(p => ({ ...p, age_range: v }))} />
                </div>
                <div className="grid grid-cols-2 gap-3 items-start">
                  <SelectWithOther label="อาชีพ" value={form.occupation} options={OPT_OCCUP} onChange={v => setForm(p => ({ ...p, occupation: v }))} />
                  <SelectWithOther label="ที่อยู่ปัจจุบัน" value={form.current_residence} options={OPT_RESIDENCE} onChange={v => setForm(p => ({ ...p, current_residence: v }))} />
                </div>
              </div>

              {/* หมวด 2 — ความสนใจ / ที่มา */}
              <div className="space-y-3">
                <p className="text-[11px] font-bold text-aviva-gold uppercase tracking-wide">2 · ความสนใจ / ที่มา</p>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="crmform-source" className="text-sm font-bold text-amber-400 mb-1 block">ช่องทางที่มา <span className="text-red-400">*</span></label>
                    <select id="crmform-source" value={form.source} onChange={e => setForm(p => ({ ...p, source: e.target.value }))}
                      className={clsx(
                        "w-full rounded-xl px-3 py-2.5 text-sm font-semibold outline-none",
                        form.source
                          ? "bg-aviva-bg border-2 border-amber-400/40 text-aviva-text focus:border-amber-400"
                          : "bg-amber-400/10 border-2 border-amber-400 text-amber-300 focus:border-amber-400",
                      )}>
                      <option value="">— เลือกช่องทางที่มา —</option>
                      {SOURCES.map(s => <option key={s} value={s}>{s}</option>)}
                    </select>
                    <p className="text-[10px] text-amber-400/80 mt-1">⚠️ ข้อมูลสำคัญสำหรับวิเคราะห์การตลาด — กรุณาเลือกให้ตรงกับความเป็นจริง ห้ามเว้นไว้ตามค่าเดิม</p>
                  </div>
                  <div>
                    <label htmlFor="crmform-plot_number" className="text-xs text-aviva-secondary mb-1 block">แปลงที่สนใจ</label>
                    <select id="crmform-plot_number" value={form.plot_number} onChange={e => setForm(p => ({ ...p, plot_number: e.target.value }))}
                      className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50">
                      <option value="">— ยังไม่ระบุ —</option>
                      {Array.from({ length: PLOT_COUNT }, (_, i) => i + 1).map(n => <option key={n} value={String(n)}>แปลง {n}</option>)}
                    </select>
                  </div>
                </div>
                <div>
                  <SelectWithOther label="ช่วงงบประมาณที่ลูกค้าแจ้ง" value={form.budget_range} options={OPT_BUDGET} onChange={v => setForm(p => ({ ...p, budget_range: v }))} />
                </div>
                <div>
                  <label htmlFor="crmform-budget" className="text-xs text-aviva-secondary mb-1 block">งบประมาณลูกค้า (บาท, ถ้าทราบ)</label>
                  <input id="crmform-budget" type="number" value={form.budget} onChange={e => setForm(p => ({ ...p, budget: e.target.value }))}
                    placeholder="เช่น 4500000"
                    className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
                  <p className="text-[10px] text-aviva-secondary/60 mt-1">ตัวเลขที่ลูกค้าบอกว่าจ่ายไหว — ใช้คัดกรอง/จับคู่แปลงเท่านั้น ไม่ใช่ราคาขาย</p>
                </div>
                <div className="grid grid-cols-2 gap-3 items-start">
                  <SelectWithOther label="สินค้าที่สนใจ" value={form.product_interest} options={OPT_PRODUCT} onChange={v => setForm(p => ({ ...p, product_interest: v }))} />
                  <SelectWithOther label="จำนวนฟังก์ชัน" value={form.room_requirement} options={OPT_ROOM} onChange={v => setForm(p => ({ ...p, room_requirement: v }))} />
                </div>
                <SelectWithOther label="เหตุผลที่เข้าชม" value={form.visit_reason} options={OPT_REASON} onChange={v => setForm(p => ({ ...p, visit_reason: v }))} />
                <div>
                  <label htmlFor="crmform-competitor_projects" className="text-xs text-aviva-secondary mb-1 block">โครงการที่เปรียบเทียบ (คู่แข่ง)</label>
                  <input id="crmform-competitor_projects" type="text" value={form.competitor_projects} onChange={e => setForm(p => ({ ...p, competitor_projects: e.target.value }))}
                    placeholder="เช่น Golden Neo, ศุภาลัย ฯลฯ"
                    className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
                </div>
              </div>


              {/* หมวด 3 — สถานะ / การเงิน */}
              <div className="space-y-3">
                <p className="text-[11px] font-bold text-aviva-gold uppercase tracking-wide">3 · สถานะ / การเงิน</p>
                <div>
                  <label htmlFor="crmform-status" className="text-xs text-aviva-secondary mb-1 block">สถานะ</label>
                  <select id="crmform-status" value={form.status} onChange={e => setForm(p => ({ ...p, status: e.target.value as LeadStatus }))}
                    className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50">
                    {crmStages.map(s => <option key={s} value={s}>{STATUS_TH[s] ?? s}</option>)}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="crmform-financing_type" className="text-xs text-aviva-secondary mb-1 block">รูปแบบการชำระ</label>
                    <select id="crmform-financing_type" value={form.financing_type} onChange={e => setForm(p => ({ ...p, financing_type: e.target.value }))}
                      className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50">
                      {["ไม่ระบุ", "เงินสด", "สินเชื่อธนาคาร"].map(s => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="crmform-urgency" className="text-xs text-aviva-secondary mb-1 block">ความเร่งด่วน</label>
                    <select id="crmform-urgency" value={form.urgency} onChange={e => setForm(p => ({ ...p, urgency: e.target.value }))}
                      className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50">
                      {["ปกติ", "เร่งด่วน", "สูงมาก"].map(s => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </div>
                </div>
                <SelectWithOther label="ผ่อน/เดือน" value={form.monthly_payment_range} options={OPT_PAYMENT} onChange={v => setForm(p => ({ ...p, monthly_payment_range: v }))} />
                <div>
                  <label htmlFor="crmform-probability" className="text-xs text-aviva-secondary mb-1 block">โอกาสปิดการขาย (Probability)</label>
                  <select id="crmform-probability" value={form.probability} onChange={e => setForm(p => ({ ...p, probability: e.target.value }))}
                    className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50">
                    <option value="">— ไม่ระบุ —</option>
                    {OPT_PROB.map(s => <option key={s} value={s}>{s}</option>)}
                  </select>
                </div>
              </div>

              {/* หมวด 4 — วันที่สำคัญ / สัญญา */}
              <div className="space-y-3">
                <p className="text-[11px] font-bold text-aviva-gold uppercase tracking-wide">4 · วันที่สำคัญ / สัญญา</p>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="crmform-next_follow_up_date" className="text-xs text-aviva-secondary mb-1 block">นัดติดตามครั้งถัดไป <span className="text-red-400">*</span></label>
                    <input id="crmform-next_follow_up_date" type="date" value={form.next_follow_up_date} onChange={e => setForm(p => ({ ...p, next_follow_up_date: e.target.value }))}
                      className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
                  </div>
                  <div>
                    <label htmlFor="crmform-delivery_date" className="text-xs text-aviva-secondary mb-1 block">นัดส่งมอบ</label>
                    <input id="crmform-delivery_date" type="date" value={form.delivery_date} onChange={e => setForm(p => ({ ...p, delivery_date: e.target.value }))}
                      className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
                  </div>
                  <div>
                    {/* วันนัดโอนล่วงหน้า — คนละเรื่องกับ transfer_date ที่ระบบบันทึกให้เองตอนปิดการขาย (Pom แจ้ง 7 ต.ค. 69) */}
                    <label htmlFor="crmform-transfer_appointment_date" className="text-xs text-aviva-secondary mb-1 block">นัดโอนกรรมสิทธิ์</label>
                    <input id="crmform-transfer_appointment_date" type="date" value={form.transfer_appointment_date} onChange={e => setForm(p => ({ ...p, transfer_appointment_date: e.target.value }))}
                      className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
                    <p className="text-[10px] text-aviva-secondary/70 mt-1">ใส่แล้วจะขึ้นในการ์ด &ldquo;นัดหมายข้างหน้า&rdquo; บนหน้าหลัก และเตือนล่วงหน้า 3 วัน</p>
                  </div>
                  <div>
                    <label htmlFor="crmform-contract_price" className="text-xs text-aviva-secondary mb-1 block">ราคาขายที่ตกลง (บาท)</label>
                    <input id="crmform-contract_price" type="number" value={form.contract_price} onChange={e => setForm(p => ({ ...p, contract_price: e.target.value }))}
                      placeholder="เช่น 5170000"
                      className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
                    <p className="text-[10px] text-aviva-secondary/70 mt-1">ราคาที่ใช้จริงในใบเสนอราคา/ใบจอง/สัญญา — ถ้าเว้นว่างระบบจะใช้งบประมาณลูกค้าแทน</p>
                  </div>
                  <div>
                    <label htmlFor="crmform-booking_deposit" className="text-xs text-aviva-secondary mb-1 block">ยอดเงินจองที่รับจริง (บาท)</label>
                    <input id="crmform-booking_deposit" type="number" min="0" value={form.booking_deposit} onChange={e => setForm(p => ({ ...p, booking_deposit: e.target.value }))}
                      placeholder={String(DEFAULT_BOOKING_DEPOSIT)}
                      className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
                    <p className="text-[10px] text-amber-400/90 mt-1 leading-relaxed">⚠️ <b>ต้องกรอกยอดที่รับจริงเอง</b> — ระบบไม่ใส่ตัวเลขให้แล้ว (ตั้งแต่ v8.07) เพราะเคยมีใบที่ยอดเป็นค่าตั้งต้นทั้งที่รับจริงไม่เท่านั้น · ตัวเลขสีจาง {DEFAULT_BOOKING_DEPOSIT.toLocaleString("th-TH")} เป็นเพียงตัวอย่างยอดที่พบบ่อย ไม่ใช่ค่าที่ถูกบันทึก · ยอดนี้จะขึ้นในใบจอง ใบขออนุมัติเงินจอง และงวดแรกของตารางผ่อน</p>
                  </div>
                  <div>
                    <label htmlFor="crmform-contract_signed_date" className="text-xs text-aviva-secondary mb-1 block">วันเซ็นสัญญา</label>
                    <input id="crmform-contract_signed_date" type="date" value={form.contract_signed_date} onChange={e => setForm(p => ({ ...p, contract_signed_date: e.target.value }))}
                      className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
                  </div>
                  <div>
                    <label htmlFor="crmform-loan_approved_date" className="text-xs text-aviva-secondary mb-1 block">วันกู้ผ่าน</label>
                    <input id="crmform-loan_approved_date" type="date" value={form.loan_approved_date} onChange={e => setForm(p => ({ ...p, loan_approved_date: e.target.value }))}
                      className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
                  </div>
                  {canBackfillDates && (
                    <>
                      <div className="col-span-2">
                        <p className="text-[10px] text-amber-400/90 leading-relaxed">
                          {user?.isManager
                            ? "👑 ปกติระบบบันทึก 2 ช่องล่างนี้ให้เองตอนเปลี่ยนสถานะ (ใส่เป็นวันที่กดเปลี่ยน) มีไว้กรอกย้อนหลังให้การขายเก่าที่นำเข้ามาโดยไม่ได้เดินผ่านขั้นตอนในแอป"
                            : editingReq
                              ? "📝 ผู้บริหารอนุมัติคำขอให้แก้วันที่การขาย จึงกรอก 2 ช่องล่างนี้ย้อนหลังได้ — ใส่วันที่จริงตามเอกสาร · แก้เสร็จแล้วส่งให้ผู้บริหารตรวจ"
                              : "🔓 ลูกค้ารายนี้ถูกปลดล็อกให้แก้ได้ จึงกรอก 2 ช่องล่างนี้ย้อนหลังได้ — ใส่วันที่จริงตามเอกสาร ไม่ใช่วันที่กรอก · ทุกการแก้ถูกบันทึกร่องรอยไว้ให้ผู้บริหารตรวจย้อน"}
                        </p>
                      </div>
                      <div>
                        <label htmlFor="crmform-booking_date" className="text-xs text-aviva-secondary mb-1 block">วันจอง (ย้อนหลัง)</label>
                        <input id="crmform-booking_date" type="date" value={form.booking_date} onChange={e => setForm(p => ({ ...p, booking_date: e.target.value }))}
                          className="w-full bg-aviva-bg border border-amber-500/25 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
                      </div>
                      <div>
                        <label htmlFor="crmform-transfer_date" className="text-xs text-aviva-secondary mb-1 block">วันโอนจริง (ย้อนหลัง)</label>
                        <input id="crmform-transfer_date" type="date" value={form.transfer_date} onChange={e => setForm(p => ({ ...p, transfer_date: e.target.value }))}
                          className="w-full bg-aviva-bg border border-amber-500/25 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
                        <p className="text-[10px] text-aviva-secondary/70 mt-1">คนละช่องกับ &ldquo;นัดโอน&rdquo; — ช่องนี้คือวันที่โอนกรรมสิทธิ์จริง</p>
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* หมวด 5 — หมายเหตุ */}
              <div className="space-y-3">
                <p className="text-[11px] font-bold text-aviva-gold uppercase tracking-wide">5 · หมายเหตุ</p>
                <textarea value={form.notes} onChange={e => setForm(p => ({ ...p, notes: e.target.value }))} rows={3}
                  placeholder="รายละเอียดความสนใจ / เหตุผลที่เข้าชม / โครงการที่เปรียบเทียบ ฯลฯ"
                  className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50 resize-none" />
              </div>

              <button onClick={handleSave} disabled={saving || !form.customer_name}
                className="w-full bg-aviva-gold text-aviva-bg font-bold py-3 rounded-2xl text-sm disabled:opacity-50">
                {saving ? "กำลังบันทึก..." : editingLead ? "บันทึกการแก้ไข" : "เพิ่มลูกค้า"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ยืนยันออกโดยไม่บันทึก */}
      {confirmDiscard && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-6" onClick={() => setConfirmDiscard(false)} role="presentation">
          <div className="w-full max-w-xs bg-aviva-card rounded-2xl p-5 border border-aviva-gold/20" onClick={e => e.stopPropagation()} role="alertdialog" aria-labelledby="confirm-discard-title">
            <p id="confirm-discard-title" className="text-sm font-bold text-aviva-text mb-1">ออกโดยไม่บันทึก?</p>
            <p className="text-xs text-aviva-secondary leading-relaxed mb-4">มีข้อมูลที่ยังไม่ได้บันทึก หากออกตอนนี้ ข้อมูลที่กรอกไว้จะหายไป</p>
            <div className="flex gap-2">
              <button onClick={() => setConfirmDiscard(false)}
                className="flex-1 py-2.5 rounded-xl text-xs font-semibold border border-aviva-gold/30 text-aviva-text">
                กรอกต่อ
              </button>
              <button onClick={() => { setConfirmDiscard(false); setShowModal(false); }}
                className="flex-1 py-2.5 rounded-xl text-xs font-bold bg-red-500/90 text-white">
                ออกไม่บันทึก
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Map Plot Detail Modal */}
      {mapPlotModal !== null && (() => {
        const n = mapPlotModal;
        const house = houses.find(h => h.plot_number === n);
        const bookedLead = leads.find(l => l.plot_number && l.plot_number === n && BOOKING_STATUSES.includes(l.status));
        const isSold = house?.status === "sold" || house?.status === "completed" || leads.some(l => l.plot_number && l.plot_number === n && l.status === "Closed Deal");
        const isBooked = !!bookedLead && !isSold;
        const interestedLeads = !isBooked && !isSold ? leads.filter(l => l.plot_number && l.plot_number === n && !BOOKING_STATUSES.includes(l.status)).sort((a, b) => b.ai_score - a.ai_score) : [];
        const displayLead = isSold ? leads.find(l => l.plot_number === n && l.status === "Closed Deal") : bookedLead;
        const STATUS_TH_MAP: Record<string, string> = { "New Lead": "ลีดใหม่", Contacted: "ติดต่อแล้ว", Interested: "สนใจ", Booking: "จอง", Contract: "ทำสัญญา", "Loan Approved": "อนุมัติสินเชื่อ", Transfer: "โอนแล้ว", "Closed Deal": "โอนแล้ว", "Not Interested": "ไม่สนใจแล้ว", Unreachable: "ติดต่อไม่ได้" };
        return (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70" onClick={() => setMapPlotModal(null)} role="presentation">
            <div className="w-full max-w-lg bg-aviva-card rounded-t-3xl p-6 pb-10 max-h-[80vh] overflow-y-auto mb-14" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="plot-modal-title">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h2 id="plot-modal-title" className="text-base font-bold text-aviva-text">แปลงที่ {n}</h2>
                  <p className="text-xs text-aviva-secondary">{house?.house_model ?? "—"} · {house?.land_size ?? "—"} ตร.วา</p>
                </div>
                <button onClick={() => setMapPlotModal(null)} aria-label="ปิด"><X size={20} className="text-aviva-secondary" /></button>
              </div>
              {(isBooked || isSold) && displayLead ? (
                <div className="space-y-3">
                  <div className={`rounded-2xl p-4 border ${isSold ? "bg-green-500/10 border-green-500/30" : "bg-yellow-500/10 border-yellow-500/30"}`}>
                    <p className="text-[10px] text-aviva-secondary mb-1">{isSold ? "โอนกรรมสิทธิ์แล้ว" : "จองแล้ว"}</p>
                    <p className="text-base font-bold text-aviva-text">{displayLead.customer_name}</p>
                    <p className="text-sm text-aviva-gold font-medium mt-0.5">{phoneDisplay(displayLead.phone)}</p>
                    {(displayLead.visit_date || displayLead.created_at) && (
                      <p className="text-[10px] text-blue-400 mt-1">📅 เยี่ยมชม {new Date(displayLead.visit_date ?? displayLead.created_at!).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" })}{displayLead.visit_time ? ` ${displayLead.visit_time} น.` : ""}</p>
                    )}
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      <span className="text-[10px] bg-aviva-bg px-2 py-0.5 rounded-full text-aviva-secondary">{STATUS_TH_MAP[displayLead.status] ?? displayLead.status}</span>
                      <span className="text-[10px] bg-aviva-bg px-2 py-0.5 rounded-full text-aviva-secondary">{displayLead.source}</span>
                      {displayLead.financing_type && displayLead.financing_type !== "ไม่ระบุ" && (
                        <span className="text-[10px] bg-aviva-bg px-2 py-0.5 rounded-full text-aviva-secondary">{displayLead.financing_type}</span>
                      )}
                    </div>
                    {displayLead.loan_approved_date && (
                      <p className="text-[10px] text-green-400 mt-2">🏦 กู้ผ่านแล้ว {new Date(displayLead.loan_approved_date).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" })}</p>
                    )}
                    {displayLead.delivery_date && (
                      <p className="text-[10px] text-aviva-gold mt-1">🏠 นัดส่งมอบ {new Date(displayLead.delivery_date).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" })}</p>
                    )}
                    {displayLead.notes && <p className="text-[10px] text-aviva-secondary/70 mt-2 leading-relaxed">{displayLead.notes}</p>}
                  </div>
                  {/* รายละเอียดครบทุกด้านของแปลงนี้ (Pom สั่ง 14 ต.ค. 69) */}
                  <PlotDetailPanel projectId={PROJECT_ID} plotNumber={n} lead={displayLead} />
                  <button onClick={() => { setSelectedLead(displayLead); setMapPlotModal(null); }}
                    className="w-full py-2.5 bg-aviva-gold/10 border border-aviva-gold/30 rounded-xl text-xs text-aviva-gold font-medium">
                    ดูข้อมูลเต็ม / เปลี่ยนสถานะ &rarr;
                  </button>
                  <button onClick={() => {
                    setEditingLead(displayLead);
                    setForm({
                      customer_name: displayLead.customer_name,
                      assigned_to: displayLead.assigned_to ?? "",
                      phone: displayLead.phone,
                      email: displayLead.email ?? "", contact_channel: displayLead.contact_channel ?? "", contact_handle: displayLead.contact_handle ?? "",
                      budget: String(displayLead.budget),
                      source: displayLead.source,
                      status: displayLead.status,
                      notes: displayLead.notes ?? "",
                      plot_number: displayLead.plot_number ? String(displayLead.plot_number) : "",
                      next_follow_up_date: displayLead.next_follow_up_date ?? "",
                      financing_type: displayLead.financing_type ?? "ไม่ระบุ",
                      urgency: displayLead.urgency ?? "ปกติ",
                      delivery_date: displayLead.delivery_date ?? "",
                      transfer_appointment_date: displayLead.transfer_appointment_date ?? "",
                      contract_price: displayLead.contract_price ? String(displayLead.contract_price) : "",
                      booking_deposit: displayLead.booking_deposit != null ? String(displayLead.booking_deposit) : "",
                      contract_signed_date: displayLead.contract_signed_date ?? "",
                      loan_approved_date: displayLead.loan_approved_date ?? "",
                      booking_date: displayLead.booking_date ?? "",
                      transfer_date: displayLead.transfer_date ?? "",
                      contact_address: displayLead.contact_address ?? "",
                      marital_status: displayLead.marital_status ?? "",
                      age_range: displayLead.age_range ?? "",
                      occupation: displayLead.occupation ?? "",
                      current_residence: displayLead.current_residence ?? "",
                      product_interest: displayLead.product_interest ?? "",
                      room_requirement: displayLead.room_requirement ?? "",
                      visit_reason: displayLead.visit_reason ?? "",
                      competitor_projects: displayLead.competitor_projects ?? "",
                      budget_range: displayLead.budget_range ?? "",
                      monthly_payment_range: displayLead.monthly_payment_range ?? "",
                      probability: displayLead.probability ?? "",
                      addr_detail: displayLead.addr_detail ?? "",
                      addr_province: displayLead.addr_province ?? "",
                      addr_amphoe: displayLead.addr_amphoe ?? "",
                      addr_tambon: displayLead.addr_tambon ?? "",
                      addr_zipcode: displayLead.addr_zipcode ?? "",
                      visit_date: displayLead.visit_date ?? "",
                      visit_time: displayLead.visit_time ?? "",
                      reported_by: displayLead.reported_by ?? "",
                      reported_at: displayLead.reported_at ?? "",
                    });
                    setShowModal(true);
                    setMapPlotModal(null);
                  }}
                    className="w-full py-2.5 bg-aviva-bg border border-aviva-gold/20 rounded-xl text-xs text-aviva-secondary font-medium flex items-center justify-center gap-1.5">
                    <Pencil size={11} /> แก้ไขข้อมูลลูกค้า
                  </button>
                  {isBooked && !isSold && (
                    <button onClick={async () => {
                      if (!displayLead) return;
                      const byName = user?.full_name ?? user?.email ?? "ระบบ";
                      await supabase.from("leads").update({ status: "Site Visit" as LeadStatus, updated_at: new Date().toISOString() }).eq("id", displayLead.id);
                      await supabase.from("houses").update({
                        status: "available", sale_status_at: thaiDateStr(),
                        sale_status_by: user?.full_name ?? user?.email ?? null,
                        sale_status_note: `ยกเลิกการจอง — ${displayLead.customer_name}`,
                      }).eq("project_id", PROJECT_ID).eq("plot_number", displayLead.plot_number);
                      await createNotification({ type: "info", title: `${displayLead.customer_name} — ยกเลิกการจอง`, message: `แปลง ${displayLead.plot_number} โดย ${byName}`, from_dept: "ฝ่ายขาย", to_dept: "ฝ่ายขาย", record_id: displayLead.id });
                      setToast({ msg: `ยกเลิกการจอง ${displayLead.customer_name} แล้ว — แปลง ${displayLead.plot_number} เปิดให้ขายอีกครั้ง`, type: "success" });
                      setMapPlotModal(null);
                      const r = rtRangeRef.current; fetchLeads(r.start, r.end, r.limit);
                    }}
                      className="w-full py-2.5 bg-red-500/10 border border-red-500/30 rounded-xl text-xs text-red-400 font-medium flex items-center justify-center gap-1.5">
                      <X size={11} /> ยกเลิกการจอง
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="bg-orange-500/10 border border-orange-500/30 rounded-2xl p-3 text-center">
                    <p className="text-sm font-bold text-orange-400">ว่าง — พร้อมขาย</p>
                  </div>
                  {/* แปลงว่างก็ยังอยากรู้ข้อมูลตัวบ้าน/งานก่อสร้างก่อนเสนอลูกค้า */}
                  <PlotDetailPanel projectId={PROJECT_ID} plotNumber={n} lead={null} />
                  <button onClick={() => {
                    setEditingLead(null);
                    const defaultFollowUp = thaiDateOf(new Date(Date.now() + 3 * 86400_000));
                    setForm({ ...emptyForm, plot_number: String(n), next_follow_up_date: defaultFollowUp });
                    setShowModal(true);
                    setMapPlotModal(null);
                  }}
                    className="w-full py-2.5 bg-aviva-gold text-aviva-bg rounded-xl text-xs font-bold flex items-center justify-center gap-1.5">
                    <Plus size={11} /> เพิ่มลูกค้าใหม่ / จองแปลงนี้
                  </button>
                  {(() => {
                    const unassigned = leads.filter(l => !l.plot_number && l.status !== "Closed Deal");
                    if (unassigned.length === 0) return null;
                    return (
                      <div className="pt-1">
                        <p className="text-xs font-semibold text-aviva-secondary mb-1.5">หรือเพิ่มจาก Lead ที่มีอยู่</p>
                        <select defaultValue=""
                          onChange={(e) => {
                            const l = leads.find(x => x.id === e.target.value);
                            if (!l) return;
                            setEditingLead(l);
                            setForm({
                              customer_name: l.customer_name,
                              assigned_to: l.assigned_to ?? "",
                              phone: l.phone,
                              email: l.email ?? "", contact_channel: l.contact_channel ?? "", contact_handle: l.contact_handle ?? "",
                              budget: String(l.budget),
                              source: l.source,
                              status: l.status,
                              notes: l.notes ?? "",
                              plot_number: String(n),
                              next_follow_up_date: l.next_follow_up_date ?? "",
                              financing_type: l.financing_type ?? "ไม่ระบุ",
                              urgency: l.urgency ?? "ปกติ",
                              delivery_date: l.delivery_date ?? "",
                              transfer_appointment_date: l.transfer_appointment_date ?? "",
                              contract_price: l.contract_price ? String(l.contract_price) : "",
                              booking_deposit: l.booking_deposit != null ? String(l.booking_deposit) : "",
                              contract_signed_date: l.contract_signed_date ?? "",
                              loan_approved_date: l.loan_approved_date ?? "",
                              booking_date: l.booking_date ?? "",
                              transfer_date: l.transfer_date ?? "",
                              contact_address: l.contact_address ?? "",
                              marital_status: l.marital_status ?? "",
                              age_range: l.age_range ?? "",
                              occupation: l.occupation ?? "",
                              current_residence: l.current_residence ?? "",
                              product_interest: l.product_interest ?? "",
                              room_requirement: l.room_requirement ?? "",
                              visit_reason: l.visit_reason ?? "",
                              competitor_projects: l.competitor_projects ?? "",
                              budget_range: l.budget_range ?? "",
                              monthly_payment_range: l.monthly_payment_range ?? "",
                              probability: l.probability ?? "",
                              addr_detail: l.addr_detail ?? "",
                              addr_province: l.addr_province ?? "",
                              addr_amphoe: l.addr_amphoe ?? "",
                              addr_tambon: l.addr_tambon ?? "",
                              addr_zipcode: l.addr_zipcode ?? "",
                              visit_date: l.visit_date ?? "",
                              visit_time: l.visit_time ?? "",
                              reported_by: l.reported_by ?? "",
                              reported_at: l.reported_at ?? "",
                            });
                            setShowModal(true);
                            setMapPlotModal(null);
                          }}
                          className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-xs text-aviva-text outline-none focus:border-aviva-gold/50">
                          <option value="">— เลือกลูกค้าจากรายชื่อ Lead —</option>
                          {unassigned.map(l => (
                            <option key={l.id} value={l.id}>{l.customer_name} · {phoneDisplay(l.phone)}{l.lead_code ? ` (${l.lead_code})` : ""}</option>
                          ))}
                        </select>
                        <p className="text-[10px] text-aviva-secondary/60 mt-1">เลือกแล้วจะเปิดฟอร์มพร้อมผูกแปลง {n} ให้อัตโนมัติ — แก้สถานะเป็น &quot;จอง&quot; แล้วกดบันทึก</p>
                      </div>
                    );
                  })()}
                  {interestedLeads.length > 0 ? (
                    <div>
                      <p className="text-xs font-semibold text-aviva-secondary mb-2">ผู้สนใจแปลงนี้ ({interestedLeads.length} ราย)</p>
                      <div className="space-y-1.5">
                        {interestedLeads.slice(0, 5).map((l, idx) => (
                          <button key={l.id} onClick={() => { setSelectedLead(l); setMapPlotModal(null); }}
                            className="w-full flex items-center justify-between bg-aviva-bg rounded-xl px-3 py-2 text-left hover:bg-aviva-gold/5">
                            <div>
                              <div>
                                <span className="text-[10px] text-aviva-secondary/50 mr-1.5">#{idx + 1}</span>
                                <span className="text-xs font-medium text-aviva-text">{l.customer_name}</span>
                              </div>
                              {(l.visit_date || l.created_at) && (
                                <span className="block text-[9px] text-blue-400/80 mt-0.5">📅 เยี่ยมชม {new Date(l.visit_date ?? l.created_at!).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" })}{l.visit_time ? ` ${l.visit_time} น.` : ""}</span>
                              )}
                            </div>
                            <span className={`text-[10px] font-bold ${l.ai_score >= 70 ? "text-green-400" : l.ai_score >= 40 ? "text-yellow-400" : "text-red-400"}`}>AI {l.ai_score}%</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-aviva-secondary/50 text-center py-4">ยังไม่มีผู้สนใจแปลงนี้</p>
                  )}
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {celebration && (
        <CelebrationModal
          event={celebration.event}
          customerName={celebration.customerName}
          plotNumber={celebration.plotNumber}
          amount={celebration.amount}
          salesPerson={celebration.salesPerson}
          onClose={() => setCelebration(null)}
        />
      )}

      {/* Floating report button */}
      <button
        onClick={async () => {
          if (!user) { setShowReportModal(true); return; }
          // ใช้ shared util เดียวกับหน้า /reports — ดึงงานของ "ตัวเอง" วันนี้ (กิจกรรมขาย, ติดต่อลูกค้า, เอกสาร, งานที่บันทึกระหว่างวัน)
          const today = thaiDateStr();
          const todayBkk = thaiDateStr();
          const auto = await buildAutoItems(user, today, todayBkk);
          setReportAutoItems(auto.map(a => ({ category: a.category as AutoReportItem["category"], description: a.description })));
          setShowReportModal(true);
        }}
        className="fixed left-4 z-40 flex items-center gap-2 bg-aviva-gold text-aviva-bg font-bold text-xs px-4 py-2.5 rounded-2xl shadow-lg shadow-aviva-gold/20 hover:bg-aviva-gold/90 active:scale-95 transition-all"
        style={{ bottom: "var(--fab-bottom)" }}
      >
        <Send size={14} /> ส่งรายงานวัน
      </button>

      <ReportSubmitModal
        open={showReportModal}
        onClose={() => setShowReportModal(false)}
        department={user?.department ?? "ฝ่ายขาย"}
        autoItems={reportAutoItems}
        onSubmitted={() => setToast({ msg: "ส่งรายงานประจำวันเรียบร้อยแล้ว", type: "success" })}
      />
    </div>
  );
}

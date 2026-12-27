"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import { AlertTriangle, CheckCircle, Clock, Plus, X, ClipboardList, Pencil, Bug, Printer, ChevronRight, ChevronDown, Camera, HardHat, FileText, Loader2, Check, Bot, Send, Trash2, ShoppingCart, CalendarRange } from "lucide-react";
import Link from "next/link";
import clsx from "clsx";
import SectionHeader from "@/components/SectionHeader";
import GlassCard from "@/components/GlassCard";
import ConstructionSyncAlert from "@/components/ConstructionSyncAlert";
import ProgressBar from "@/components/ProgressBar";
import AIInsightPanel from "@/components/AIInsightPanel";
import DeptBriefingPanel from "@/components/DeptBriefingPanel";
import DeptAIChat from "@/components/DeptAIChat";
import PeriodFilter, { type Period } from "@/components/PeriodFilter";
import Toast, { type ToastType } from "@/components/Toast";
import { supabase } from "@/lib/supabase";
import { createNotification, notifyActivityLine } from "@/lib/notify";
import { useCurrentUser } from "@/lib/user-context";
import { useFocusHighlight } from "@/lib/use-focus-highlight";
import { maskPhone } from "@/lib/mask";
import { generateDocNumber } from "@/lib/doc-numbers";
import { calcSlaDueAt } from "@/lib/approval-matrix";
import AttachDocButton from "@/components/AttachDocButton";
import { renderDocShell, renderItemsTable, esc, type DocTemplate } from "@/lib/doc-templates";
import SignedImg from "@/components/SignedImg";
import { PhotoGallery } from "@/components/PhotoGallery";
import { toSignedUrl } from "@/lib/storage";
import { authFetch } from "@/lib/auth-fetch";
import WorkflowTimeline from "@/components/WorkflowTimeline";
import { logWorkflowEvent, createWorkQueue, closeWorkQueue, notifyPush, notifyContractor } from "@/lib/workflow-events";
import { nudgeApproval, waitDaysFrom } from "@/lib/nudge";
import { logAction } from "@/lib/audit";
import { uploadPhotos, uploadFailText } from "@/lib/upload-photos";
import { attachDocumentToEntity } from "@/lib/doc-attach";
import { MATERIAL_CATEGORIES, DEFAULT_MATERIAL_CATEGORY } from "@/lib/material-categories";
import MultiPhotoInput from "@/components/MultiPhotoInput";
import { thaiDateStr } from "@/lib/thai-date";
import { countOpenDefects } from "@/lib/defects";

const PROJECT_ID = "aaaaaaaa-0000-0000-0000-000000000001";

type HouseStatus = "complete" | "on-track" | "delayed";
type FilterStatus = "all" | "complete" | "building" | "delayed" | "not_started";
type Tab = "reports" | "defects";
type Part = "inspect" | "daily" | "purchase";

/** สถานะก่อสร้าง — คนละเรื่องกับสถานะการขายใน houses.status (Pom อนุมัติแยก 21 ต.ค. 69) */
type ConstructionStatus = "not_started" | "in_progress" | "completed";
const CONSTRUCTION_OPTIONS: { value: ConstructionStatus; label: string }[] = [
  { value: "not_started", label: "ยังไม่เริ่ม" },
  { value: "in_progress", label: "กำลังก่อสร้าง" },
  { value: "completed",   label: "เสร็จแล้ว" },
];
const asConstructionStatus = (v: string | null | undefined): ConstructionStatus =>
  v === "completed" || v === "not_started" ? v : "in_progress";

interface House {
  id: string;
  house_number: string;
  status: HouseStatus;
  progress: number;
  contractor: string;
  phase: string;
  delayed_days: number;
  planned_completion_date: string | null;
  site_engineer: string | null;
  plot_number: number | null;
  house_model: string | null;
  land_size: number | null;
  contractor_line_id: string | null;
  contractor_phone: string | null;
  plot_code?: string | null;
  construction_status?: string | null;
  contract_no?: string | null;
  contract_start_date?: string | null;
  contract_end_date?: string | null;
}

interface Report {
  id: string;
  house_id: string;
  work_detail: string;
  work_type: string | null;
  progress: number;
  issue: string;
  created_at: string;
  photo_url: string | null;
  photo_urls: string[] | null;
  /** คำอธิบายรูป ลำดับตรงกับ photo_urls แบบ 1:1 (Pom สั่งเพิ่ม 30 ต.ค. 69) */
  photo_captions: string[] | null;
  reported_by: string | null;
}

interface Defect {
  defect_id: string;
  house_id: string | null;
  defect_category: string;
  description: string;
  status: string;
  reported_at: string;
  resolved_at: string | null;
  severity: string;
  assigned_to: string;
  due_date: string | null;
  installment_no?: number | null;
}

interface Installment {
  id: string;
  house_id: string;
  installment_no: number;
  name: string;
  status: string;
  amount: number;
  rejection_reason?: string | null;
  rejection_count?: number | null;
  created_by_name?: string | null;
  contractor_ack_name?: string | null;
  contractor_acknowledged_at?: string | null;
  paid_by?: string | null;
  paid_at?: string | null;
  labor_cost?: number | null;
  material_cost?: number | null;
  created_at?: string;
  wht_rate?: number | null;
  penalty_per_day?: number | null;
  days_late?: number | null;
  retention_rate?: number | null;
  net_payout?: number | null;
}

interface WorkItem {
  id: string;
  template_id: string;
  item_name: string;
  seq_order: number;
  category: string | null;
  criteria: string | null;
}

interface Inspection {
  id: string;
  contractor_installment_id: string;
  work_item_id: string;
  work_item_name: string;
  result: 'pass' | 'acceptable' | 'fail' | 'pending';
  note: string | null;
  photo_url: string | null;
  photo_urls: string[] | null;
  sub_contractor_name: string | null;
  inspected_by: string | null;
  inspected_at: string | null;
}

interface InstTemplate {
  id: string;
  installment_number: number;
  name: string;
  description: string | null;
}

interface InstTask {
  id: string;
  installment_id: string;
  task_no: number;
  task_name: string;
  is_complete: boolean;
  photo_url: string | null;
  photo_urls: string[] | null;
  notes: string | null;
}

interface PurchaseOrder {
  id: string;
  po_number: string | null;
  supplier_name: string;
  items: { name: string; qty: number; unit: string; unit_price: number }[];
  total_amount: number | null;
  status: string;
  requested_by: string | null;
  notes: string | null;
  created_at: string;
  approved_by?: string | null;
}

interface PrLineItem {
  name: string;
  qty: string;
  unit: string;
  unit_price: string;
}

// โหมด A — template "ใบสั่งซื้อวัสดุ" สำหรับ PO (ใช้เลข po_number เดิม)
function poTemplates(po: PurchaseOrder): DocTemplate[] {
  return [{
    key: "po",
    label: "ใบสั่งซื้อวัสดุ",
    docType: "po",
    fixedNumber: po.po_number ?? undefined,
    render: (docNumber) => {
      const items = (po.items ?? []) as { name: string; qty: number; unit: string; unit_price: number }[];
      const rows = items.map((it, i) => [i + 1, it.name, it.qty, it.unit, it.unit_price, it.qty * it.unit_price]);
      const total = po.total_amount ?? items.reduce((s, it) => s + it.qty * it.unit_price, 0);
      const body = `
        <table><tbody>
          <tr><th style="width:28%">ผู้จำหน่าย</th><td>${esc(po.supplier_name)}</td></tr>
          <tr><th>ผู้ขอซื้อ</th><td>${esc(po.requested_by ?? "-")}</td></tr>
        </tbody></table>
        ${renderItemsTable(["ลำดับ", "รายการ", "จำนวน", "หน่วย", "ราคา/หน่วย", "รวม"], rows)}
        <table class="totals"><tbody>
          <tr><td style="text-align:right">รวมเป็นเงินทั้งสิ้น</td><td style="text-align:right;font-weight:700">${total.toLocaleString()} บาท</td></tr>
        </tbody></table>
        ${po.notes ? `<p style="margin-top:10px"><b>หมายเหตุ:</b> ${esc(po.notes)}</p>` : ""}`;
      return renderDocShell({ title: "ใบสั่งซื้อวัสดุ", docNumber, bodyHtml: body, signLabels: ["ผู้ขอซื้อ", "ผู้อนุมัติ", "ผู้จำหน่าย"] });
    },
  }];
}

// โหมด A — template "ใบเบิกงวดงาน" สำหรับงวดงานผู้รับเหมา
function installmentDocTemplates(inst: Installment, houseName: string): DocTemplate[] {
  return [{
    key: "inst_bill",
    label: "ใบเบิกงวดงาน",
    docType: "installment_bill",
    prefix: "INST",
    render: (docNumber) => {
      const labor = inst.labor_cost ?? 0;
      const material = inst.material_cost ?? 0;
      const rows: (string | number)[][] = [];
      if (labor) rows.push(["ค่าแรง", labor]);
      if (material) rows.push(["ค่าวัสดุ", material]);
      if (!rows.length) rows.push(["ค่างวดงาน", inst.amount ?? 0]);
      const body = `
        <table><tbody>
          <tr><th style="width:28%">ยูนิต/บ้านเลขที่</th><td>${esc(houseName)}</td></tr>
          <tr><th>งวดที่</th><td>${inst.installment_no} — ${esc(inst.name)}</td></tr>
          ${inst.contractor_ack_name ? `<tr><th>ผู้รับเหมา</th><td>${esc(inst.contractor_ack_name)}</td></tr>` : ""}
        </tbody></table>
        ${renderItemsTable(["รายการ", "จำนวนเงิน (บาท)"], rows)}
        <table class="totals"><tbody>
          <tr><td style="text-align:right">รวมเบิกงวดนี้</td><td style="text-align:right;font-weight:700">${(inst.amount ?? 0).toLocaleString()} บาท</td></tr>
        </tbody></table>`;
      return renderDocShell({ title: "ใบเบิกงวดงานก่อสร้าง", docNumber, bodyHtml: body, signLabels: ["ผู้รับเหมา", "ผู้ควบคุมงาน", "ผู้อนุมัติ"] });
    },
  }];
}

const statusConfig = {
  complete: { label: "เสร็จแล้ว", icon: CheckCircle, color: "text-green-400", bg: "bg-green-400/10 border-green-400/20" },
  "on-track": { label: "ตามแผน", icon: Clock, color: "text-blue-400", bg: "bg-blue-400/10 border-blue-400/20" },
  delayed: { label: "ล่าช้า", icon: AlertTriangle, color: "text-red-400", bg: "bg-red-400/10 border-red-400/20" },
};

const instStatusConfig: Record<string, { label: string; color: string }> = {
  pending:   { label: "รอดำเนินการ", color: "bg-gray-500/20 text-gray-400" },
  in_review: { label: "รอตรวจสอบ",  color: "bg-yellow-500/20 text-yellow-400" },
  approved:  { label: "อนุมัติแล้ว", color: "bg-blue-500/20 text-blue-400" },
  paid:      { label: "จ่ายแล้ว",    color: "bg-green-500/20 text-green-400" },
  rejected:   { label: "ถูกปฏิเสธ",  color: "bg-red-500/20 text-red-400" },
};

// 3.2: ยอดจ่ายสุทธิงวดงาน = ยอดงวด − หัก ณ ที่จ่าย − ค่าปรับล่าช้า − เงินประกันผลงาน
function calcNetPayout(inst: { amount: number; wht_rate?: number | null; penalty_per_day?: number | null; days_late?: number | null; retention_rate?: number | null }) {
  const amount = Number(inst.amount) || 0;
  const wht = amount * (Number(inst.wht_rate ?? 3) / 100);
  const penalty = Number(inst.penalty_per_day ?? 0) * Number(inst.days_late ?? 0);
  const retention = amount * (Number(inst.retention_rate ?? 5) / 100);
  const net = Math.max(0, amount - wht - penalty - retention);
  return { amount, wht, penalty, retention, net };
}
const baht0 = (n: number) => "฿" + Math.round(n).toLocaleString("th-TH");

const INSTALLMENT_NAMES = [
  "งวด 1 — งานฝานราก", "งวด 2 — งานเสาและคาน", "งวด 3 — งานพื้นชั้น 1",
  "งวด 4 — งานผนังชั้น 1", "งวด 5 — งานโครงหลังคา", "งวด 6 — งานหลังคา",
  "งวด 7 — งานผนังภายนอก", "งวด 8 — งานระบบน้ำ-ไฟ", "งวด 9 — งานตกแต่งภายใน",
  "งวด 10 — งานส่งมอบ",
];

const defectStatusConfig: Record<string, { label: string; color: string }> = {
  Open:        { label: "พบปัญหา",    color: "bg-red-500/20 text-red-400" },
  "In Progress":{ label: "กำลังแก้ไข", color: "bg-yellow-500/20 text-yellow-400" },
  Resolved:    { label: "แก้ไขแล้ว",  color: "bg-green-500/20 text-green-400" },
};

const DEFECT_CATEGORIES = ["งานสี", "งานฝ้า", "งานพื้น", "งานประตู-หน้าต่าง", "งานระบบน้ำ", "งานไฟฟ้า", "อื่นๆ"];
const WORK_TYPES = ["งานตรวจสอบ", "ติดตามงานเก่า", "แก้ไขงานซ่อมแซม", "งานเอกสาร", "งานติดต่อภายนอก", "อื่นๆ"];

const progressColor = (pct: number): "gold" | "green" | "red" =>
  pct === 100 ? "green" : pct < 50 ? "red" : "gold";

function houseLabel(h: House): string {
  return `แปลงที่ ${h.plot_number ?? "—"} / ที่ดิน ${h.land_size ?? "—"} ตร.วา / ${h.house_model ?? "AVA"}`;
}

// สถานะการก่อสร้างจริง — อิง construction_status + progress + delayed_days (ไม่ใช่ sales status)
type ConsState = "complete" | "building" | "delayed" | "not_started";
// v8.30: วันล่าช้าที่ "คำนวณ" จากกำหนดเสร็จ (planned_completion_date → สำรอง contract_end_date) เทียบวันนี้ตามเวลาไทย
// ใช้แสดงผล/จัดสถานะเท่านั้น ไม่เขียนกลับฐานข้อมูล · ค่า delayed_days ที่กรอกเองยังคงอยู่ตามเดิม
function computedDelayDays(h: House, today: string = thaiDateStr()): number {
  if (h.construction_status === "completed" || (h.progress ?? 0) >= 100) return 0;
  const due = (h.planned_completion_date || h.contract_end_date || "").slice(0, 10);
  if (!due) return 0;
  const diff = Math.floor((Date.parse(today) - Date.parse(due)) / 86_400_000);
  return Number.isFinite(diff) && diff > 0 ? diff : 0;
}

function consState(h: House): ConsState {
  if ((h.delayed_days ?? 0) > 0 || computedDelayDays(h) > 0) return "delayed";
  if (h.construction_status === "completed" || (h.progress ?? 0) >= 100) return "complete";
  if (h.construction_status === "in_progress" || (h.progress ?? 0) > 0) return "building";
  return "not_started";
}

const filterBoxes: { key: FilterStatus; label: string; border: string; numColor: string }[] = [
  { key: "all",         label: "ทั้งหมด",       border: "border-aviva-gold/30",   numColor: "text-aviva-gold"   },
  { key: "complete",    label: "เสร็จแล้ว",     border: "border-green-400/30",    numColor: "text-green-400"    },
  { key: "building",    label: "กำลังก่อสร้าง", border: "border-blue-400/30",     numColor: "text-blue-400"     },
  { key: "delayed",     label: "ล่าช้า",          border: "border-red-400/30",      numColor: "text-red-400"      },
  { key: "not_started", label: "ยังไม่เริ่ม",    border: "border-gray-400/30",     numColor: "text-gray-400"     },
];

// v8.30: ตัวช่วย "แบ่งงวดจากราคาจ้าง" — แอดมินกรอกราคาจ้างรวม + % ต่องวด ดูยอดก่อน แล้วเขียนเฉพาะ amount ของงวดที่ยัง pending
function InstallmentSplitPanel({ installments, onApply }: {
  installments: Installment[];
  onApply: (rows: { id: string; amount: number }[]) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [total, setTotal] = useState("");
  const [pcts, setPcts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const pending = installments.filter(i => i.status === "pending");
  if (pending.length === 0) return null;
  const totalNum = Number(total) || 0;
  const pctSum = pending.reduce((s, i) => s + (Number(pcts[i.id]) || 0), 0);
  const preview = pending.map(i => ({ id: i.id, name: i.name, amount: Math.round(totalNum * (Number(pcts[i.id]) || 0) / 100) }));
  const previewSum = preview.reduce((s, r) => s + r.amount, 0);
  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className="w-full text-[11px] text-aviva-gold border border-dashed border-aviva-gold/30 rounded-xl py-2">
        แบ่งงวดจากราคาจ้าง ({pending.length} งวดที่ยังไม่ส่งตรวจ)
      </button>
    );
  }
  return (
    <GlassCard className="p-3 space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-xs font-bold text-aviva-text">แบ่งงวดจากราคาจ้าง</p>
        <button onClick={() => setOpen(false)} aria-label="ปิด" className="text-aviva-secondary"><X size={13} /></button>
      </div>
      <div className="flex items-center gap-2">
        <span className="text-[10px] text-aviva-secondary">ราคาจ้างรวม (บาท)</span>
        <input type="number" min="0" value={total} onChange={e => setTotal(e.target.value)} className="flex-1 bg-aviva-bg border border-aviva-gold/20 rounded-lg px-2 py-1 text-xs text-aviva-text outline-none" />
      </div>
      {preview.map(r => (
        <div key={r.id} className="flex items-center gap-2 text-[11px]">
          <span className="flex-1 truncate text-aviva-secondary">{r.name}</span>
          <input type="number" min="0" max="100" placeholder="%" value={pcts[r.id] ?? ""} onChange={e => setPcts(p => ({ ...p, [r.id]: e.target.value }))} className="w-16 bg-aviva-bg border border-aviva-gold/20 rounded-lg px-2 py-0.5 text-xs text-aviva-text outline-none" />
          <span className="w-24 text-right text-aviva-text">฿{r.amount.toLocaleString("th-TH")}</span>
        </div>
      ))}
      <div className={clsx("flex justify-between text-[11px] font-semibold", Math.abs(pctSum - 100) > 0.01 ? "text-orange-400" : "text-green-400")}>
        <span>รวม {pctSum.toLocaleString("th-TH")}%</span>
        <span>฿{previewSum.toLocaleString("th-TH")}</span>
      </div>
      <p className="text-[10px] text-aviva-secondary/70">เขียนเฉพาะมูลค่างวดที่ยังไม่ส่งตรวจ (pending) · งวดที่ส่งตรวจ/อนุมัติแล้วไม่ถูกแก้</p>
      <button
        disabled={busy || totalNum <= 0 || preview.every(r => r.amount <= 0)}
        onClick={async () => { setBusy(true); await onApply(preview.filter(r => r.amount > 0).map(r => ({ id: r.id, amount: r.amount }))); setBusy(false); setOpen(false); }}
        className="w-full bg-aviva-gold text-aviva-bg font-bold py-2 rounded-xl text-xs disabled:opacity-50">
        {busy ? "กำลังบันทึก..." : "บันทึกมูลค่างวด"}
      </button>
    </GlassCard>
  );
}

function InspectionPanel({
  inst, inspections, instTemplates, instWorkItems,
  uploadingInsp, savingInsp, onEnsure, onSave, onUpload,
}: {
  inst: Installment;
  inspections: Inspection[];
  instTemplates: InstTemplate[];
  instWorkItems: WorkItem[];
  uploadingInsp: string | null;
  savingInsp: boolean;
  onEnsure: () => Promise<Inspection[]>;
  onSave: (insp: Inspection, result: 'pass' | 'acceptable' | 'fail', note: string, sub: string) => Promise<void>;
  onUpload: (insp: Inspection, files: File[]) => Promise<void>;
}) {
  const [loaded, setLoaded] = useState(false);
  const [localInsps, setLocalInsps] = useState<Inspection[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [subs, setSubs] = useState<Record<string, string>>({});

  useEffect(() => {
    if (inspections.length > 0) {
      setLocalInsps(inspections);
      setLoaded(true);
    }
  }, [inspections]);

  const init = async () => {
    const result = await onEnsure();
    setLocalInsps(result);
    setLoaded(true);
  };

  if (!loaded) {
    return (
      <button onClick={init} className="w-full py-2 text-xs text-aviva-secondary border border-aviva-gold/10 rounded-xl bg-aviva-bg/50 hover:border-aviva-gold/30">
        โหลดรายการตรวจงาน
      </button>
    );
  }

  const tmpl = instTemplates.find(t => t.installment_number === inst.installment_no);
  const wis = instWorkItems.filter(w => w.template_id === (tmpl?.id ?? ""));

  if (wis.length === 0 && localInsps.length === 0) {
    return <p className="text-[11px] text-aviva-secondary/60 text-center py-2">ยังไม่มีรายการงานในงวดนี้</p>;
  }

  const displayInsps = localInsps.length > 0 ? localInsps : inspections;
  const passCount = displayInsps.filter(i => i.result === 'pass').length;
  const okCount = displayInsps.filter(i => i.result === 'acceptable').length;
  const failCount = displayInsps.filter(i => i.result === 'fail').length;

  return (
    <div className="space-y-2">
      {displayInsps.length > 0 && (
        <div className="flex items-center gap-2 text-[10px]">
          <span className="text-aviva-secondary">รายการงาน:</span>
          <span className="text-green-400 font-bold">✓ {passCount}</span>
          <span className="text-yellow-400 font-bold">~ {okCount}</span>
          <span className="text-red-400 font-bold">✗ {failCount}</span>
          <span className="text-aviva-secondary/60">/ {displayInsps.length}</span>
        </div>
      )}
      {displayInsps.map(insp => (
        <div key={insp.id} className={clsx("bg-aviva-bg rounded-xl p-3 border", insp.result === 'pass' ? "border-green-500/30" : insp.result === 'acceptable' ? "border-yellow-500/30" : insp.result === 'fail' ? "border-red-500/30" : "border-aviva-gold/10")}>
          <div className="mb-2">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-medium text-aviva-text">{insp.work_item_name}</p>
                {(() => { const crit = wis.find(w => w.id === insp.work_item_id)?.criteria; return crit ? <p className="text-[10px] text-aviva-gold/70 mt-0.5">เกณฑ์: {crit}</p> : null; })()}
              </div>
              <div className="flex gap-1 flex-shrink-0">
                <button onClick={() => onSave(insp, 'pass', notes[insp.id] ?? insp.note ?? "", subs[insp.id] ?? insp.sub_contractor_name ?? "")}
                  disabled={savingInsp}
                  className={clsx("px-2 py-1 rounded-lg text-[10px] font-bold border transition-all", insp.result === 'pass' ? "bg-green-500 text-white border-green-500" : "bg-aviva-bg text-green-400 border-green-500/30 hover:bg-green-500/10")}>
                  ดี
                </button>
                <button onClick={() => onSave(insp, 'acceptable', notes[insp.id] ?? insp.note ?? "", subs[insp.id] ?? insp.sub_contractor_name ?? "")}
                  disabled={savingInsp}
                  className={clsx("px-2 py-1 rounded-lg text-[10px] font-bold border transition-all", insp.result === 'acceptable' ? "bg-yellow-500 text-white border-yellow-500" : "bg-aviva-bg text-yellow-400 border-yellow-500/30 hover:bg-yellow-500/10")}>
                  พอใช้
                </button>
                <button onClick={() => onSave(insp, 'fail', notes[insp.id] ?? insp.note ?? "", subs[insp.id] ?? insp.sub_contractor_name ?? "")}
                  disabled={savingInsp}
                  className={clsx("px-2 py-1 rounded-lg text-[10px] font-bold border transition-all", insp.result === 'fail' ? "bg-red-500 text-white border-red-500" : "bg-aviva-bg text-red-400 border-red-500/30 hover:bg-red-500/10")}>
                  ไม่ผ่าน
                </button>
              </div>
            </div>
          </div>
          <input placeholder="หมายเหตุ / เหตุผล"
            defaultValue={insp.note ?? ""}
            onChange={e => setNotes(prev => ({ ...prev, [insp.id]: e.target.value }))}
            className="w-full bg-aviva-bg/50 border border-aviva-gold/10 rounded-lg px-2 py-1 text-[11px] text-aviva-secondary placeholder:text-aviva-secondary/30 outline-none mb-1.5" />
          <input placeholder="ผู้รับเหมาเฉพาะงานนี้ (ถ้ามี)"
            defaultValue={insp.sub_contractor_name ?? ""}
            onChange={e => setSubs(prev => ({ ...prev, [insp.id]: e.target.value }))}
            className="w-full bg-aviva-bg/50 border border-aviva-gold/10 rounded-lg px-2 py-1 text-[11px] text-aviva-secondary placeholder:text-aviva-secondary/30 outline-none mb-1.5" />
          <div className="flex items-center gap-2">
            <label className="cursor-pointer relative">
              <input type="file" accept="image/*" capture="environment" multiple className="hidden"
                onChange={e => { const fs = Array.from(e.target.files ?? []); if (fs.length) onUpload(insp, fs); e.target.value = ""; }} />
              {uploadingInsp === insp.id
                ? <div className="w-10 h-10 rounded-lg bg-aviva-bg border border-aviva-gold/10 flex items-center justify-center"><Loader2 size={12} className="text-aviva-gold animate-spin" /></div>
                : (insp.photo_urls?.length ?? 0) > 0 || insp.photo_url
                  ? <><SignedImg src={insp.photo_urls?.[0] ?? insp.photo_url} alt="รูปตรวจ" imgClassName="w-10 h-10 rounded-lg object-cover border border-aviva-gold/20" />
                      {(insp.photo_urls?.length ?? 0) > 1 && <span className="absolute -top-1 -right-1 bg-aviva-gold text-aviva-bg text-[8px] font-bold rounded-full w-4 h-4 flex items-center justify-center">{insp.photo_urls!.length}</span>}</>
                  : <div className="w-10 h-10 rounded-lg bg-aviva-bg border border-aviva-gold/10 flex items-center justify-center"><Camera size={12} className="text-aviva-secondary/50" /></div>
              }
            </label>
            {insp.inspected_by && (
              <p className="text-[10px] text-aviva-secondary/60">ตรวจโดย: {insp.inspected_by}</p>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

export default function ConstructionPage() {
  const user = useCurrentUser();
  const [houses, setHouses] = useState<House[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [defects, setDefects] = useState<Defect[]>([]);
  const [loading, setLoading] = useState(true);
  const [filterStatus, setFilterStatus] = useState<FilterStatus>("all");
  const [part, setPart] = useState<Part>("inspect");
  const [tab, setTab] = useState<Tab>("reports");
  const [showModal, setShowModal] = useState(false);
  const [selectedHouse, setSelectedHouse] = useState<House | null>(null);
  const [saving, setSaving] = useState(false);
  const [editingReport, setEditingReport] = useState<Report | null>(null);
  const [editingHouse, setEditingHouse] = useState<House | null>(null);
  const [showHouseEditModal, setShowHouseEditModal] = useState(false);
  const [showDefectModal, setShowDefectModal] = useState(false);
  const [defectHouse, setDefectHouse] = useState<House | null>(null);

  const [instHouse, setInstHouse] = useState<House | null>(null);
  const [houseCustomer, setHouseCustomer] = useState<{ customer_name: string; phone: string; status: string; notes: string | null; loan_approved_date: string | null; delivery_date: string | null } | null>(null);
  const [installments, setInstallments] = useState<Installment[]>([]);
  const [instTasks, setInstTasks] = useState<InstTask[]>([]);
  const [expandedInst, setExpandedInst] = useState<string | null>(null);
  const [loadingInst, setLoadingInst] = useState(false);
  const [inspections, setInspections] = useState<Inspection[]>([]);
  const [instTemplates, setInstTemplates] = useState<InstTemplate[]>([]);
  const [instWorkItems, setInstWorkItems] = useState<WorkItem[]>([]);
  const [uploadingInsp, setUploadingInsp] = useState<string | null>(null);
  const fetchGenRef = useRef(0);
  const [savingInsp, setSavingInsp] = useState(false);

  const [houseForm, setHouseForm] = useState({ house_number: "", contractor: "", phase: "", delayed_days: "", status: "in_progress" as ConstructionStatus, progress: "", planned_completion_date: "", site_engineer: "", contract_no: "", contract_start_date: "", contract_end_date: "" });
  const [form, setForm] = useState({ house_id: "", work_detail: "", progress: "", issue: "", new_status: "in_progress" as ConstructionStatus, reported_by: "", work_type: "งานตรวจสอบ" });
  const [defectForm, setDefectForm] = useState({ house_id: "", defect_category: "งานสี", description: "", severity: "medium", assigned_to: "", due_date: "", installment_no: "" });

  const [toast, setToast] = useState<{ msg: string; type: ToastType } | null>(null);
  const [uploadingTask, setUploadingTask] = useState<string | null>(null);
  const [confirmInst, setConfirmInst] = useState<Installment | null>(null);
  const [showAckModal, setShowAckModal] = useState(false);
  const [ackName, setAckName] = useState("");
  const [ackInst, setAckInst] = useState<Installment | null>(null);
  const [newTaskInputs, setNewTaskInputs] = useState<Record<string, string>>({});
  const [customerPlots, setCustomerPlots] = useState<Set<number>>(new Set());
  const [showAI, setShowAI] = useState(false);
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrder[]>([]);
  const [showPRModal, setShowPRModal] = useState(false);
  const [savingPR, setSavingPR] = useState(false);
  const [prForm, setPrForm] = useState({ supplier_name: "", notes: "", house_id: "", category: DEFAULT_MATERIAL_CATEGORY as string });
  const [prItems, setPrItems] = useState<PrLineItem[]>([{ name: "", qty: "1", unit: "ชิ้น", unit_price: "0" }]);
  const [prFiles, setPrFiles] = useState<File[]>([]);
  const [aiMessages, setAiMessages] = useState<{ role: "user" | "assistant"; content: string }[]>([]);
  const [aiInput, setAiInput] = useState("");
  const [aiLoading, setAiLoading] = useState(false);
  const [dailyPhotos, setDailyPhotos] = useState<File[]>([]);
  const [dailyExistingUrls, setDailyExistingUrls] = useState<string[]>([]);
  // คำอธิบายรูป — แยกเป็น 2 ชุดเหมือนตัวรูป (รูปเดิมที่อัปแล้ว / รูปใหม่ที่เพิ่งเลือก)
  // ทั้งคู่ผูกกับรูปด้วยลำดับ ตอนบันทึกจึงต่อกันตามลำดับเดียวกับ photo_urls
  const [dailyCaptions, setDailyCaptions] = useState<string[]>([]);
  const [dailyExistingCaptions, setDailyExistingCaptions] = useState<string[]>([]);
  const [uploadingDailyPhoto, setUploadingDailyPhoto] = useState(false);

  const [rptPeriod, setRptPeriod] = useState<Period>("month");
  const [rptStart, setRptStart] = useState(() => { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth()+1).padStart(2,"0")}-01`; });
  const [rptEnd, setRptEnd] = useState(() => thaiDateStr());
  const [rptLimit, setRptLimit] = useState(50);

  const [showSummaryModal, setShowSummaryModal] = useState(false);
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [summaryForm, setSummaryForm] = useState({ reporter: "", contractor_summary: "", daily_summary: "", problems: "", date: "" });
  const [summaryPhotos, setSummaryPhotos] = useState<File[]>([]);
  const [uploadingSummaryPhoto, setUploadingSummaryPhoto] = useState(false);
  const [sendingSummary, setSendingSummary] = useState(false);

  const instPanelRef = useRef<HTMLDivElement>(null);
  useFocusHighlight();

  // ทวงถามอนุมัติงวดงาน (ผู้ส่งเบิกกดเตือนผู้บริหาร) — จำกัด 1 ครั้ง/วัน/เรื่อง
  const [nudgedInst, setNudgedInst] = useState<Set<string>>(new Set());
  const [nudgingInst, setNudgingInst] = useState<string | null>(null);
  const nudgeInst = async (inst: Installment) => {
    if (nudgingInst) return;
    setNudgingInst(inst.id);
    const byName = user?.full_name ?? user?.email ?? "ฝ่ายก่อสร้าง";
    const r = await nudgeApproval({
      recordId: inst.id, workflowType: "Installment_Review",
      itemLabel: `งวดงาน: ${inst.name}`, toDept: "ฝ่ายบริหาร", fromDept: "ฝ่ายก่อสร้าง",
      link: "/approvals", actorName: byName, actorRole: user?.role ?? null,
      waitDays: inst.created_at ? waitDaysFrom(inst.created_at) : 0,
    });
    if (!r.ok) setToast({ msg: r.reason ?? "ทวงถามไม่สำเร็จ", type: "error" });
    else setToast({ msg: "ส่งทวงถามผู้บริหารแล้ว", type: "success" });
    setNudgedInst((s) => new Set(s).add(inst.id));
    setNudgingInst(null);
  };

  const fetchData = (limit = rptLimit) => {
    let rptQ = supabase.from("construction_reports").select("*");
    if (rptStart) rptQ = rptQ.gte("created_at", rptStart);
    if (rptEnd) rptQ = rptQ.lte("created_at", rptEnd + "T23:59:59");
    Promise.all([
      supabase.from("houses").select("*,plot_code,construction_status").eq("project_id", PROJECT_ID).order("plot_number").limit(300),
      rptQ.order("created_at", { ascending: false }).limit(limit),
      supabase.from("defects").select("*").order("reported_at", { ascending: false }).limit(50),
      supabase.from("leads").select("plot_number").eq("project_id", PROJECT_ID).in("status", ["Booking", "Contract", "Loan Approved", "Closed Deal"]).is("duplicate_of", null),
    ]).then(async ([hRes, rRes, dRes, leadRes]) => {
      // D2: กัน null หลัง reset ข้อมูลก่อสร้าง (progress/contractor อาจเป็น null)
      setHouses(((hRes.data ?? []) as House[]).map(h => ({ ...h, progress: h.progress ?? 0, contractor: h.contractor ?? "—", phase: h.phase ?? "", delayed_days: h.delayed_days ?? 0, plot_code: h.plot_code ?? null, construction_status: h.construction_status ?? null })));

      // Convert photo_urls to signed URLs
      const reports = (rRes.data as Report[]) ?? [];
      console.log("[Construction] Raw reports count:", reports.length);
      console.log("[Construction] Sample report photo_urls:", reports.slice(0, 3).map(r => ({ id: r.id, photo_urls: r.photo_urls, photo_url: r.photo_url })));
      const signedReports = await Promise.all(
        reports.map(async (r) => ({
          ...r,
          photo_urls: r.photo_urls ? await Promise.all(r.photo_urls.map(url => toSignedUrl(url).then(signed => signed || url))) : r.photo_urls,
          photo_url: r.photo_url ? (await toSignedUrl(r.photo_url)) || r.photo_url : r.photo_url,
        }))
      );
      console.log("[Construction] Signed reports sample:", signedReports.slice(0, 3).map(r => ({ id: r.id, photo_urls: r.photo_urls, photo_url: r.photo_url })));
      setReports(signedReports);

      setDefects((dRes.data as Defect[]) ?? []);
      const plots = new Set<number>((leadRes.data ?? []).filter((d: { plot_number: number | null }) => d.plot_number != null).map((d: { plot_number: number }) => d.plot_number));
      setCustomerPlots(plots);
      setLoading(false);
    });
  };

  useEffect(() => { setRptLimit(50); fetchData(50); }, [rptStart, rptEnd]);

  useEffect(() => {
    supabase.from("purchase_orders").select("*")
      .eq("project_id", PROJECT_ID)
      .order("created_at", { ascending: false }).limit(300)
      .limit(100)
      .then(({ data }) => setPurchaseOrders((data as PurchaseOrder[]) ?? []));
  }, []);

  const fetchInstallments = async (house: House) => {
    const gen = ++fetchGenRef.current;
    setInstHouse(house);
    setHouseCustomer(null);
    setLoadingInst(true);
    setExpandedInst(null);
    setInspections([]);
    if (house.plot_number) {
      const { data: cust } = await supabase.from("leads")
        .select("customer_name,phone,status,notes,loan_approved_date,delivery_date")
        .eq("project_id", PROJECT_ID)
        .eq("plot_number", house.plot_number)
        .in("status", ["Booking", "Contract", "Loan Approved", "Closed Deal"])
        .is("duplicate_of", null)
        .maybeSingle();
      if (fetchGenRef.current !== gen) return;
      if (cust) setHouseCustomer(cust as { customer_name: string; phone: string; status: string; notes: string | null; loan_approved_date: string | null; delivery_date: string | null });
    }

    const { data: templates } = await supabase.from("installment_templates")
      .select("id,installment_number,name,description")
      .eq("project_id", PROJECT_ID)
      .order("installment_number").limit(300);
    const tmplList = (templates as InstTemplate[]) ?? [];
    setInstTemplates(tmplList);

    const tmplIds = tmplList.map(t => t.id);
    let wiList: WorkItem[] = [];
    if (tmplIds.length > 0) {
      const { data: wis } = await supabase.from("installment_work_items")
        .select("id,template_id,item_name,seq_order,category,criteria")
        .in("template_id", tmplIds)
        .order("seq_order").limit(300);
      wiList = (wis as WorkItem[]) ?? [];
    }
    setInstWorkItems(wiList);

    const { data: existing, error: fetchErr } = await supabase.from("contractor_installments")
      .select("*").eq("house_id", house.id).order("installment_no").limit(300);
    let insts = (existing as Installment[]) ?? [];
    if (!fetchErr && insts.length === 0 && tmplList.length > 0) {
      const rows = tmplList.map(t => ({ house_id: house.id, installment_no: t.installment_number, name: t.name, status: "pending", amount: 0 }));
      const { data: created } = await supabase.from("contractor_installments").insert(rows).select();
      insts = (created as Installment[]) ?? [];
    } else if (!fetchErr && insts.length === 0) {
      const rows = INSTALLMENT_NAMES.map((name, i) => ({ house_id: house.id, installment_no: i + 1, name, status: "pending", amount: 0 }));
      const { data: created } = await supabase.from("contractor_installments").insert(rows).select();
      insts = (created as Installment[]) ?? [];
    }
    if (fetchGenRef.current !== gen) return;
    setInstallments(insts);

    if (insts.length > 0) {
      const { data: insps } = await supabase.from("installment_inspections")
        .select("*").in("contractor_installment_id", insts.map(i => i.id));
      if (fetchGenRef.current !== gen) return;
      setInspections((insps as Inspection[]) ?? []);
    }

    const { data: tasks } = await supabase.from("installment_tasks")
      .select("*").in("installment_id", insts.map(i => i.id)).order("task_no").limit(300);
    if (fetchGenRef.current !== gen) return;
    setInstTasks((tasks as InstTask[]) ?? []);

    setLoadingInst(false);
    setTimeout(() => instPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 150);
  };

  const ensureInspections = async (inst: Installment): Promise<Inspection[]> => {
    const tmpl = instTemplates.find(t => t.installment_number === inst.installment_no);
    if (!tmpl) return [];
    const wis = instWorkItems.filter(w => w.template_id === tmpl.id);
    const existing = inspections.filter(i => i.contractor_installment_id === inst.id);
    const missingWis = wis.filter(wi => !existing.some(e => e.work_item_id === wi.id));
    if (missingWis.length > 0) {
      const rows = missingWis.map(wi => ({ contractor_installment_id: inst.id, work_item_id: wi.id, work_item_name: wi.item_name, result: 'pending' }));
      const { data: created } = await supabase.from("installment_inspections").insert(rows).select();
      const newInsps = (created as Inspection[]) ?? [];
      setInspections(prev => [...prev, ...newInsps]);
      return [...existing, ...newInsps];
    }
    return existing;
  };

  const saveInspectionResult = async (insp: Inspection, result: 'pass' | 'acceptable' | 'fail', note: string, subContractor: string) => {
    setSavingInsp(true);
    const updates = { result, note: note || null, sub_contractor_name: subContractor || null, inspected_by: user?.full_name ?? user?.email ?? null, inspected_at: new Date().toISOString() };
    await supabase.from("installment_inspections").update(updates).eq("id", insp.id);
    setInspections(prev => prev.map(i => i.id === insp.id ? { ...i, ...updates } : i));
    setSavingInsp(false);
  };

  const uploadInspectionPhoto = async (insp: Inspection, files: File[]) => {
    if (!files.length) return;
    setUploadingInsp(insp.id);
    const newUrls = await uploadPhotos("installment-photos", `inspections/${insp.id}`, files);
    if (!newUrls.length) { setUploadingInsp(null); setToast({ msg: "อัปโหลดรูปไม่สำเร็จ", type: "error" }); return; }
    const merged = [...(insp.photo_urls ?? []), ...newUrls];
    await supabase.from("installment_inspections").update({ photo_urls: merged, photo_url: merged[0] }).eq("id", insp.id);
    setInspections(prev => prev.map(i => i.id === insp.id ? { ...i, photo_urls: merged, photo_url: merged[0] } : i));
    setUploadingInsp(null);
    setToast({ msg: `อัปโหลดรูปสำเร็จ ${newUrls.length} รูป`, type: "success" });
  };

  const toggleTask = async (task: InstTask) => {
    const updated = !task.is_complete;
    await supabase.from("installment_tasks").update({ is_complete: updated, verified_at: updated ? new Date().toISOString() : null }).eq("id", task.id);
    setInstTasks(prev => prev.map(t => t.id === task.id ? { ...t, is_complete: updated } : t));
  };

  const doAdvanceInst = async (inst: Installment) => {
    // ฝ่ายก่อสร้างเดินงานได้ถึง "approved" เท่านั้น — การจ่ายเงิน (approved→paid) ทำผ่านฝ่ายการเงิน
    // เพื่อให้ทุกการจ่ายลงบัญชี (JV) เสมอ · กันเส้นทางคู่ที่ตั้ง paid โดยไม่ลงบัญชี
    const next: Record<string, string> = { pending: "in_review", in_review: "approved" };
    const newStatus = next[inst.status] ?? inst.status;
    if (newStatus === inst.status) return;
    if (inst.status === "pending") {
      const instInsps = inspections.filter(i => i.contractor_installment_id === inst.id);
      if (instInsps.length > 0 && !instInsps.every(i => i.result === 'pass' || i.result === 'acceptable')) {
        setToast({ msg: "ต้องตรวจทุกรายการเป็น ดี หรือ พอใช้ ก่อนส่งตรวจสอบ (ยังมีรายการไม่ผ่าน/ยังไม่ตรวจ)", type: "error" });
        setConfirmInst(null); return;
      }
      // v8.30: งวดมูลค่า 0 บาทห้ามส่งตรวจ (แถวงวดสร้างอัตโนมัติด้วย amount 0)
      if (!(Number(inst.amount) > 0)) {
        setToast({ msg: "กรอกมูลค่างวดก่อนส่งตรวจ", type: "error" });
        setConfirmInst(null); return;
      }
    }
    if (inst.status === "in_review" && !user?.isManager) {
      setToast({ msg: "ต้องรออนุมัติจากผู้จัดการผ่านหน้าระบบอนุมัติ", type: "error" });
      setConfirmInst(null); return;
    }
    // v8.30: ด่าน Defect อ่านจากฐานข้อมูลโดยตรง (นับทั้ง Open/In Progress และ open/in_progress ของคิว QC)
    // เดิมกรองจากรายการ defects ที่โหลดไว้ในหน้า และนับเฉพาะตัวพิมพ์ใหญ่ — defect จากคิว QC หลุดด่าน
    {
      const gate = await countOpenDefects(supabase, inst.house_id);
      if (gate.error) {
        setToast({ msg: "ตรวจสอบรายการ Defect ไม่สำเร็จ — ยังดำเนินการต่อไม่ได้ กรุณาลองใหม่", type: "error" });
        setConfirmInst(null); return;
      }
      if (gate.count > 0) {
        setToast({ msg: `มี Defect ที่ยังไม่แก้ไข ${gate.count} รายการ — ต้องแก้ไขให้ครบ (Resolved) ก่อน${inst.status === "pending" ? "ส่งตรวจสอบ" : "อนุมัติงวด"}`, type: "error" });
        setConfirmInst(null); return;
      }
    }
    const byName = user?.full_name ?? user?.email ?? "Unknown";
    const updatePayload: Record<string, string | null> = { status: newStatus };
    if (newStatus === "in_review") updatePayload.created_by_name = byName;
    await supabase.from("contractor_installments").update(updatePayload).eq("id", inst.id);
    setInstallments(prev => prev.map(i => i.id === inst.id ? { ...i, status: newStatus, ...(newStatus === "in_review" ? { created_by_name: byName } : {}) } : i));
    const statusLabels: Record<string, string> = { in_review: "ส่งตรวจสอบแล้ว", approved: "อนุมัติงวดแล้ว", paid: "บันทึกจ่ายเงินแล้ว" };
    const notifType: Record<string, "info" | "approval" | "success"> = { in_review: "info", approved: "approval", paid: "success" };
    if (newStatus === "in_review") {
      const docNum = await generateDocNumber("INST");
      const docIndex = `${docNum} | ${inst.name}${instHouse ? ` — ${instHouse.house_number}` : ""} | โดย ${byName}`;
      const slaDue = calcSlaDueAt("Installment_Review");
      await supabase.from("approval_logs").insert({
        workflow_type: "Installment_Review",
        source_doc_index: docIndex,
        source_record_id: inst.id,
        submitted_by_user_id: user?.id ?? null,
        current_approver_role: user?.isAdmin ? "admin" : "manager",
        action_taken: "Pending",
        amount: inst.amount ?? null,
        sla_due_at: slaDue,
        assigned_to_name: "ผู้จัดการ",
      });
      // Phase 1 — audit trail + route work to the manager's inbox
      await logWorkflowEvent({
        workflowType: "Installment_Review",
        sourceRecordId: inst.id,
        docIndex,
        eventType: "submitted",
        stageFrom: "pending",
        stageTo: "in_review",
        actorName: byName,
        actorRole: user?.isManager ? "manager" : "engineer",
        routedToRole: "manager",
        routedToName: "ผู้จัดการ",
        amount: inst.amount ?? null,
      });
      await createWorkQueue({
        workflowType: "Installment_Review",
        sourceRecordId: inst.id,
        docIndex,
        title: `อนุมัติงวดงาน: ${inst.name}${instHouse ? ` — ${instHouse.house_number}` : ""}`,
        amount: inst.amount ?? null,
        assignedRole: "manager",
        slaDueAt: slaDue,
      });
      notifyPush("ฝ่ายบริหาร", "งวดงานรออนุมัติ", `${inst.name}${instHouse ? ` — ${instHouse.house_number}` : ""}`, "/approvals", `inst-${inst.id}`);
    }
    await createNotification({
      type: notifType[newStatus] ?? "info",
      title: `${inst.name} — ${statusLabels[newStatus] ?? newStatus}`,
      message: `${instHouse ? `ยูนิต ${instHouse.house_number} · ` : ""}โดย ${byName}`,
      from_dept: "ฝ่ายก่อสร้าง",
      to_dept: newStatus === "in_review" ? "ผู้บริหาร" : undefined,
    });
    setToast({ msg: statusLabels[newStatus] ?? newStatus, type: "success" });
    setConfirmInst(null);
  };

  const rejectInstallment = async (inst: Installment, reason: string) => {
    await supabase.from("contractor_installments").update({
      status: "rejected", rejection_reason: reason, rejected_at: new Date().toISOString(), rejection_count: (inst.rejection_count ?? 0) + 1,
    }).eq("id", inst.id);
    await supabase.from("approval_logs").update({ action_taken: "Rejected" })
      .eq("source_record_id", inst.id).eq("action_taken", "Pending");
    await closeWorkQueue(inst.id, "manager", user?.full_name ?? user?.email ?? null);
    await logWorkflowEvent({
      workflowType: "Installment_Review",
      sourceRecordId: inst.id,
      eventType: "rejected",
      actorName: user?.full_name ?? user?.email ?? "ผู้บริหาร",
      actorRole: "manager",
      routedToRole: "engineer",
      conditionNote: reason || "ตีกลับให้แก้ไข",
      amount: inst.amount ?? null,
    });
    notifyPush("ฝ่ายก่อสร้าง", "งวดงานถูกตีกลับ", `${inst.name} — ${reason || "กรุณาตรวจสอบ"}`, "/construction", `inst-${inst.id}`);
    notifyContractor(instHouse?.contractor_line_id, "rejected", reason);
    setInstallments(prev => prev.map(i => i.id === inst.id ? { ...i, status: "rejected", rejection_reason: reason } : i));
    await createNotification({ type: "info", title: `${inst.name} — ถูกปฏิเสธ`, message: reason || "กรุณาตรวจสอบและแก้ไขก่อนส่งใหม่", from_dept: "ผู้บริหาร" });
    setToast({ msg: "ปฏิเสธงวดงานแล้ว — แจ้งวิศวกรแล้ว", type: "success" });
  };

  // v8.30: บันทึกผลแบ่งงวด — เขียนเฉพาะ amount และเฉพาะแถวที่ยัง pending (เงื่อนไขซ้ำที่ฐานข้อมูล)
  const applyInstallmentSplit = async (rows: { id: string; amount: number }[]) => {
    if (!user?.isAdmin) return;
    let ok = 0;
    for (const r of rows) {
      const { data: ch, error } = await supabase.from("contractor_installments").update({ amount: r.amount })
        .eq("id", r.id).eq("status", "pending").select("id");
      if (!error && ch && ch.length > 0) {
        ok++;
        setInstallments(prev => prev.map(i => i.id === r.id ? { ...i, amount: r.amount } : i));
      }
    }
    setToast({ msg: ok === rows.length ? `บันทึกมูลค่างวดแล้ว ${ok} งวด` : `บันทึกได้ ${ok}/${rows.length} งวด — บางงวดถูกส่งตรวจไปแล้วหรือบันทึกไม่สำเร็จ`, type: ok === rows.length ? "success" : "warning" });
  };

  const approvePO = async (po: PurchaseOrder) => {
    const byName = user?.full_name ?? user?.email ?? "Unknown";
    // v8.30: อนุมัติได้เฉพาะใบที่ยัง "รออนุมัติ" — กันกดซ้ำ/อนุมัติพร้อมกันจากอีกหน้า
    // หน้านี้สร้างใบด้วยสถานะ "pending" ส่วนหน้าสำนักงานใช้ "pending_approval" จึงรับทั้งสองค่า
    const { data: poChanged, error: poErr } = await supabase.from("purchase_orders").update({ status: "approved" })
      .eq("id", po.id).in("status", ["pending", "pending_approval"]).select("id");
    if (poErr) { setToast({ msg: "อนุมัติไม่สำเร็จ: " + poErr.message, type: "error" }); return; }
    if (!poChanged || poChanged.length === 0) {
      setToast({ msg: "ใบสั่งซื้อนี้ถูกดำเนินการไปแล้ว", type: "info" });
      fetchData();
      return;
    }
    await supabase.from("approval_logs").update({ action_taken: "Approved", action_timestamp: new Date().toISOString(), approver_email: user?.email })
      .eq("source_record_id", po.id).eq("workflow_type", "Material_Purchase").eq("action_taken", "Pending");
    await closeWorkQueue(po.id, "manager", byName);
    await logWorkflowEvent({
      workflowType: "Material_Purchase",
      sourceRecordId: po.id,
      docIndex: po.po_number ? `${po.po_number} | ${po.supplier_name}` : po.supplier_name,
      eventType: "approved",
      stageFrom: "pending",
      stageTo: "approved",
      actorName: byName,
      actorRole: "manager",
      routedToRole: "finance",
      routedToName: "การเงิน",
      amount: po.total_amount ?? null,
    });
    setPurchaseOrders(prev => prev.map(p => p.id === po.id ? { ...p, status: "approved" } : p));
    await createNotification({
      type: "success",
      title: `อนุมัติจัดซื้อแล้ว`,
      message: `${po.po_number} | ${po.supplier_name} ฿${po.total_amount?.toLocaleString("th-TH") ?? "0"}`,
      from_dept: "ผู้บริหาร",
      to_dept: "การเงิน",
    });
    setToast({ msg: "อนุมัติจัดซื้อแล้ว ✓", type: "success" });
  };

  const rejectPO = async (po: PurchaseOrder) => {
    const byName = user?.full_name ?? user?.email ?? "Unknown";
    await supabase.from("purchase_orders").update({ status: "rejected" }).eq("id", po.id);
    await supabase.from("approval_logs").update({ action_taken: "Rejected", action_timestamp: new Date().toISOString(), approver_email: user?.email })
      .eq("source_record_id", po.id).eq("workflow_type", "Material_Purchase").eq("action_taken", "Pending");
    await closeWorkQueue(po.id, "manager", byName);
    await logWorkflowEvent({
      workflowType: "Material_Purchase",
      sourceRecordId: po.id,
      docIndex: po.po_number ? `${po.po_number} | ${po.supplier_name}` : po.supplier_name,
      eventType: "rejected",
      stageFrom: "pending",
      stageTo: "rejected",
      actorName: byName,
      actorRole: "manager",
      amount: po.total_amount ?? null,
    });
    setPurchaseOrders(prev => prev.map(p => p.id === po.id ? { ...p, status: "rejected" } : p));
    await createNotification({
      type: "info",
      title: `ปฏิเสธจัดซื้อ`,
      message: `${po.po_number} | ${po.supplier_name}`,
      from_dept: "ผู้บริหาร",
      to_dept: "ฝ่ายก่อสร้าง",
    });
    setToast({ msg: "ปฏิเสธจัดซื้อแล้ว", type: "success" });
  };

  const advanceInstStatus = (inst: Installment) => {
    // ก่อสร้างเดินได้ถึง approved เท่านั้น — จ่ายเงินทำที่ฝ่ายการเงิน (ลง JV เสมอ)
    const next: Record<string, string> = { pending: "in_review", rejected: "in_review", in_review: "approved" };
    if (!next[inst.status] || next[inst.status] === inst.status) return;
    if (inst.status === "pending" || inst.status === "rejected") {
      setAckInst(inst);
      setAckName(instHouse?.contractor ?? "");
      setShowAckModal(true);
      return;
    }
    setConfirmInst(inst);
  };

  const handleAckAndSubmit = async () => {
    if (!ackInst || !ackName.trim()) return;
    const now = new Date().toISOString();
    await supabase.from("contractor_installments").update({
      contractor_ack_name: ackName.trim(),
      contractor_acknowledged_at: now,
    }).eq("id", ackInst.id);
    setInstallments(prev => prev.map(i => i.id === ackInst.id ? { ...i, contractor_ack_name: ackName.trim(), contractor_acknowledged_at: now } : i));
    await logWorkflowEvent({
      workflowType: "Installment_Review",
      sourceRecordId: ackInst.id,
      eventType: "acknowledged",
      actorName: ackName.trim(),
      actorRole: "contractor",
      conditionNote: "ผู้รับเหมารับทราบงวดงาน",
    });
    const inst = ackInst;
    setShowAckModal(false);
    setAckInst(null);
    setAckName("");
    setConfirmInst(inst);
  };

  const printCertificate = (inst: Installment) => {
    if (!instHouse) return;
    const dateStr = new Date().toLocaleDateString("th-TH", { year: "numeric", month: "long", day: "numeric" });
    const instInsps = inspections.filter(i => i.contractor_installment_id === inst.id);
    const passCount = instInsps.filter(i => i.result === "pass" || i.result === "acceptable").length;
    const resultText = (r: string) => r === "pass" ? { c: "#1E4A35", t: "ดี" } : r === "acceptable" ? { c: "#B8860B", t: "พอใช้" } : r === "fail" ? { c: "#c0392b", t: "ไม่ผ่าน" } : { c: "#999", t: "-" };
    const rows = instInsps.map(i => { const rt = resultText(i.result); return `<tr><td>${i.work_item_name}</td><td style="color:${rt.c};font-weight:bold">${rt.t}</td><td>${i.note ?? ""}</td><td>${i.inspected_by ?? ""}</td></tr>`; }).join("");
    const ackDate = inst.contractor_acknowledged_at ? new Date(inst.contractor_acknowledged_at).toLocaleDateString("th-TH", { day: "numeric", month: "long", year: "numeric" }) : "—";
    const paidDate = inst.paid_at ? new Date(inst.paid_at).toLocaleDateString("th-TH", { day: "numeric", month: "long", year: "numeric" }) : "—";
    const laborLine = (inst.labor_cost || inst.material_cost) ? `<div><b>ค่าแรง:</b> ฿${(inst.labor_cost ?? 0).toLocaleString("th-TH")}</div><div><b>ค่าวัสดุ:</b> ฿${(inst.material_cost ?? 0).toLocaleString("th-TH")}</div>` : "";
    const w = window.open("", "_blank");
    if (!w) return;
    w.document.write(`<!DOCTYPE html><html lang="th"><head><meta charset="UTF-8"><title>ใบรับรองผลงาน — ${inst.name}</title><style>*{box-sizing:border-box}body{font-family:"IBM Plex Sans Thai","Noto Sans Thai",Arial,sans-serif;margin:0;padding:32px;font-size:13px;color:#1a1a1a}.header{border-bottom:3px solid #1E4A35;padding-bottom:16px;margin-bottom:20px}.logo{font-size:20px;font-weight:900;color:#1E4A35;letter-spacing:2px}.logo span{color:#D4AF37}h2{font-size:15px;font-weight:700;margin:6px 0 0}.meta{font-size:11px;color:#666;margin-top:4px}table{width:100%;border-collapse:collapse;font-size:12px;margin:12px 0}th{background:#1E4A35;color:#D4AF37;padding:8px;text-align:left;font-size:11px}td{padding:7px 8px;border-bottom:1px solid #eee}tr:nth-child(even) td{background:#fafafa}.box{background:#f9f9f9;border:1px solid #ddd;border-radius:8px;padding:12px;margin:10px 0;display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:12px}.box-green{background:#f0f7f3;border-color:#1E4A35}.sig-row{display:flex;gap:32px;margin-top:48px;padding-top:16px;border-top:1px solid #eee}.sig{flex:1;text-align:center}.sig-line{border-top:1px solid #555;margin:40px 0 6px}.sig-role{font-size:11px;color:#444;font-weight:600}.sig-name{font-size:10px;color:#888;margin-top:2px}.btns{position:fixed;top:16px;right:16px;display:flex;gap:8px}.btn{padding:8px 16px;border-radius:8px;border:none;font-size:13px;cursor:pointer;font-weight:600}.btn-p{background:#1E4A35;color:#D4AF37}.btn-c{background:#eee;color:#333}@media print{.btns{display:none!important}}</style></head><body><div class="btns"><button class="btn btn-p" onclick="window.print()">พิมพ์</button><button class="btn btn-c" onclick="window.close()">ปิด</button></div><div class="header"><div class="logo">AVIVA <span>Private</span></div><h2>ใบรับรองผลงาน (Certificate of Completion)</h2><div class="meta">โครงการ AVIVA Private &nbsp;·&nbsp; วันที่พิมพ์: ${dateStr}</div></div><div class="box"><div><b>ยูนิต:</b> ${instHouse.house_number}</div><div><b>ผู้รับเหมา:</b> ${instHouse.contractor ?? "—"}</div><div><b>งวดงาน:</b> ${inst.name}</div><div><b>มูลค่างวด:</b> ฿${inst.amount.toLocaleString("th-TH")}</div><div><b>วิศวกรควบคุม:</b> ${instHouse.site_engineer ?? "—"}</div><div><b>สถานะ:</b> <span style="color:#1E4A35;font-weight:bold">จ่ายแล้ว ✓</span></div>${laborLine}</div><p style="font-size:12px;margin:8px 0">ผลการตรวจงาน: ผ่าน <b style="color:#1E4A35">${passCount}</b> / ${instInsps.length} รายการ</p><table><thead><tr><th>รายการงาน</th><th>ผล</th><th>หมายเหตุ</th><th>ตรวจโดย</th></tr></thead><tbody>${rows || "<tr><td colspan='4' style='text-align:center;color:#999'>ยังไม่มีรายการตรวจ</td></tr>"}</tbody></table><div class="box box-green"><div><b>ผู้รับเหมาลงชื่อรับทราบ:</b> ${inst.contractor_ack_name ?? "—"}</div><div><b>วันที่รับทราบ:</b> ${ackDate}</div><div><b>อนุมัติจ่ายโดย:</b> ${inst.paid_by ?? "—"}</div><div><b>วันที่จ่าย:</b> ${paidDate}</div></div><div class="sig-row"><div class="sig"><div class="sig-line"></div><div class="sig-role">วิศวกรควบคุมงาน</div><div class="sig-name">(${instHouse.site_engineer ?? "..................................."})</div></div><div class="sig"><div class="sig-line"></div><div class="sig-role">ผู้จัดการโครงการ</div><div class="sig-name">(...................................)</div></div><div class="sig"><div class="sig-line"></div><div class="sig-role">ผู้รับเหมา</div><div class="sig-name">(${inst.contractor_ack_name ?? "..................................."})</div></div></div><p style="margin-top:20px;font-size:10px;color:#bbb;text-align:center">จัดทำโดยระบบ AVIVA ONE &nbsp;·&nbsp; เอกสารนี้ออกโดยระบบอัตโนมัติหลังอนุมัติงวดงาน</p></body></html>`);
    w.document.close();
  };

  // พิมพ์เอกสารตรวจสอบคุณภาพงาน (QC Checklist) ตามเลย์เอาต์เอกสารจริง — จัดกลุ่มหมวด + 3 ระดับ ดี/พอใช้/ไม่ผ่าน + เกณฑ์ยอมรับ
  const printQCChecklist = (inst: Installment) => {
    if (!instHouse) return;
    const dateStr = new Date().toLocaleDateString("th-TH", { year: "numeric", month: "long", day: "numeric" });
    const instInsps = inspections.filter(i => i.contractor_installment_id === inst.id);
    const tmpl = instTemplates.find(t => t.installment_number === inst.installment_no);
    const wis = instWorkItems.filter(w => w.template_id === (tmpl?.id ?? ""));
    const critOf = (wid: string) => wis.find(w => w.id === wid)?.criteria ?? "";
    const catOf = (wid: string) => wis.find(w => w.id === wid)?.category ?? "อื่น ๆ";
    // จัดกลุ่มตามหมวด (เรียงตามลำดับ work item)
    const cats: string[] = [];
    wis.slice().sort((a, b) => (a.seq_order ?? 0) - (b.seq_order ?? 0)).forEach(w => { const c = w.category ?? "อื่น ๆ"; if (!cats.includes(c)) cats.push(c); });
    if (cats.length === 0) cats.push("อื่น ๆ");
    const mark = (r: string, want: string) => r === want ? '<span style="color:#1E4A35;font-weight:900">✓</span>' : "";
    let bodyRows = "";
    let no = 0;
    for (const cat of cats) {
      bodyRows += `<tr class="cat"><td colspan="6">${cat}</td></tr>`;
      const catInsps = instInsps.filter(i => catOf(i.work_item_id) === cat);
      for (const i of catInsps) {
        no++;
        const crit = critOf(i.work_item_id);
        bodyRows += `<tr><td style="text-align:center">${no}</td><td>${i.work_item_name}${crit ? `<div class="crit">เกณฑ์: ${crit}</div>` : ""}</td><td style="text-align:center">${mark(i.result, "pass")}</td><td style="text-align:center">${mark(i.result, "acceptable")}</td><td style="text-align:center">${mark(i.result, "fail")}</td><td>${i.note ?? ""}</td></tr>`;
      }
    }
    const w = window.open("", "_blank");
    if (!w) return;
    w.document.write(`<!DOCTYPE html><html lang="th"><head><meta charset="UTF-8"><title>เอกสารตรวจสอบคุณภาพงาน — ${instHouse.house_number} งวด ${inst.installment_no}</title><style>*{box-sizing:border-box}body{font-family:'IBM Plex Sans Thai','Noto Sans Thai',Arial,sans-serif;margin:0;padding:28px;font-size:12px;color:#1a1a1a}.header{text-align:center;border-bottom:2px solid #1E4A35;padding-bottom:10px;margin-bottom:12px}.logo{font-size:16px;font-weight:900;color:#1E4A35;letter-spacing:1px}.logo span{color:#D4AF37}h2{font-size:14px;font-weight:700;margin:4px 0 0}.meta{display:grid;grid-template-columns:1fr 1fr;gap:2px 16px;font-size:11px;margin:10px 0;border:1px solid #ddd;padding:8px;border-radius:6px}table{width:100%;border-collapse:collapse;font-size:11px}th{background:#1E4A35;color:#fff;padding:6px 6px;font-size:10px;border:1px solid #1E4A35}td{padding:5px 6px;border:1px solid #ddd;vertical-align:top}tr.cat td{background:#f0f7f3;font-weight:700;color:#1E4A35;font-size:11px}.crit{font-size:9px;color:#B8860B;margin-top:2px}.sig-row{display:flex;gap:40px;margin-top:36px}.sig{flex:1;text-align:center}.sig-line{border-top:1px solid #555;margin:40px 0 6px}.sig-role{font-size:11px;color:#444;font-weight:600}.sig-name{font-size:10px;color:#888}.btns{position:fixed;top:16px;right:16px;display:flex;gap:8px}.btn{padding:8px 16px;border-radius:8px;border:none;font-size:13px;cursor:pointer;font-weight:600}.btn-p{background:#1E4A35;color:#D4AF37}.btn-c{background:#eee;color:#333}@media print{.btns{display:none!important}body{padding:16px}}</style></head><body><div class="btns"><button class="btn btn-p" onclick="window.print()">พิมพ์</button><button class="btn btn-c" onclick="window.close()">ปิด</button></div><div class="header"><div class="logo">AVIVA <span>Private</span></div><h2>เอกสารตรวจสอบคุณภาพงาน (Quality Checklist)</h2></div><div class="meta"><div><b>โครงการ:</b> AVIVA Private</div><div><b>แปลง/ยูนิต:</b> ${instHouse.house_number}</div><div><b>ผู้รับเหมา:</b> ${instHouse.contractor ?? "—"}</div><div><b>งวดที่:</b> ${inst.installment_no} — ${inst.name}</div><div><b>ผู้ควบคุมงาน:</b> ${instHouse.site_engineer ?? "—"}</div><div><b>วันที่ตรวจ:</b> ${dateStr}</div></div><table><thead><tr><th style="width:6%">ลำดับ</th><th>รายการตรวจสอบ</th><th style="width:9%">ดี</th><th style="width:9%">พอใช้</th><th style="width:9%">ไม่ผ่าน</th><th style="width:22%">หมายเหตุ</th></tr></thead><tbody>${bodyRows || "<tr><td colspan='6' style='text-align:center;color:#999'>ยังไม่มีรายการตรวจ (ตั้งค่าได้ที่ ตั้งค่า → รายการตรวจคุณภาพงาน)</td></tr>"}</tbody></table><div class="sig-row"><div class="sig"><div class="sig-line"></div><div class="sig-role">ผู้ควบคุมงาน (ตรวจรับ)</div><div class="sig-name">(${instHouse.site_engineer ?? "..................................."})</div></div><div class="sig"><div class="sig-line"></div><div class="sig-role">ผู้รับเหมา</div><div class="sig-name">(${instHouse.contractor ?? "..................................."})</div></div></div><p style="margin-top:20px;font-size:10px;color:#bbb;text-align:center">จัดทำโดยระบบ AVIVA ONE · เกณฑ์ตรวจปรับได้ที่ ตั้งค่า → รายการตรวจคุณภาพงาน (QC)</p></body></html>`);
    w.document.close();
  };

  // พิมพ์ใบสรุปงวดงานทั้งสัญญา (ทุกงวดในใบเดียว + ยอดสะสม) ตามเลย์เอาต์เอกสารผู้รับเหมา
  // ใช้สูตรจ่ายจริงของแอป (calcNetPayout: amount − WHT − retention − ค่าปรับ) — ยังไม่รวม VAT (รอ Pom ยืนยันสูตร)
  const printInstallmentSummary = () => {
    if (!instHouse) return;
    const dateStr = new Date().toLocaleDateString("th-TH", { year: "numeric", month: "long", day: "numeric" });
    const rows2 = installments.filter(i => i.house_id === instHouse.id).sort((a, b) => (a.installment_no ?? 0) - (b.installment_no ?? 0));
    const contractTotal = rows2.reduce((s, i) => s + (Number(i.amount) || 0), 0);
    let cumulative = 0;
    const VAT_RATE = 0.07;
    const bodyRows = rows2.map(i => {
      const p = calcNetPayout(i);
      const vat = p.amount * VAT_RATE;
      const isPaid = i.status === "paid";
      if (isPaid) cumulative += p.net;
      const payDate = i.paid_at ? new Date(i.paid_at).toLocaleDateString("th-TH", { day: "2-digit", month: "2-digit", year: "numeric" }) : "";
      return `<tr><td style="text-align:center">${i.installment_no}</td><td>${i.name}</td><td style="text-align:right">${baht0(p.amount)}</td><td style="text-align:right;color:#1E4A35">${baht0(vat)}</td><td style="text-align:right;color:#c0392b">${baht0(p.retention)}</td><td style="text-align:right;color:#c0392b">${baht0(p.wht)}</td><td style="text-align:right;color:#c0392b">${p.penalty ? baht0(p.penalty) : "-"}</td><td style="text-align:right;font-weight:700">${baht0(p.net)}</td><td style="text-align:right;color:#1E4A35">${isPaid ? baht0(cumulative) : "-"}</td><td style="text-align:center;font-size:9px">${isPaid ? "จ่าย " + payDate : (i.status === "approved" ? "อนุมัติ" : i.status === "pending" ? "รอตรวจ" : "-")}</td></tr>`;
    }).join("");
    const totNet = rows2.reduce((s, i) => s + calcNetPayout(i).net, 0);
    const totVat = rows2.reduce((s, i) => s + (Number(i.amount) || 0) * VAT_RATE, 0);
    const w = window.open("", "_blank");
    if (!w) return;
    w.document.write(`<!DOCTYPE html><html lang="th"><head><meta charset="UTF-8"><title>ใบส่งงานผู้รับเหมา — ${instHouse.house_number}</title><style>*{box-sizing:border-box}body{font-family:'IBM Plex Sans Thai','Noto Sans Thai',Arial,sans-serif;margin:0;padding:26px;font-size:12px;color:#1a1a1a}.header{text-align:center;border-bottom:2px solid #1E4A35;padding-bottom:8px;margin-bottom:10px}.logo{font-size:16px;font-weight:900;color:#1E4A35;letter-spacing:1px}.logo span{color:#D4AF37}h2{font-size:14px;font-weight:700;margin:4px 0 0}.meta{display:grid;grid-template-columns:1fr 1fr;gap:2px 16px;font-size:11px;margin:10px 0;border:1px solid #ddd;padding:8px;border-radius:6px}table{width:100%;border-collapse:collapse;font-size:10px;margin-top:8px}th{background:#1E4A35;color:#fff;padding:5px 4px;font-size:9px;border:1px solid #1E4A35;text-align:center}td{padding:4px 5px;border:1px solid #ddd}tfoot td{font-weight:700;background:#f0f7f3}.sig-row{display:flex;gap:40px;margin-top:36px}.sig{flex:1;text-align:center}.sig-line{border-top:1px solid #555;margin:40px 0 6px}.sig-role{font-size:11px;color:#444;font-weight:600}.sig-name{font-size:10px;color:#888}.note{font-size:9px;color:#B8860B;margin-top:8px}.btns{position:fixed;top:16px;right:16px;display:flex;gap:8px}.btn{padding:8px 16px;border-radius:8px;border:none;font-size:13px;cursor:pointer;font-weight:600}.btn-p{background:#1E4A35;color:#D4AF37}.btn-c{background:#eee;color:#333}@media print{.btns{display:none!important}body{padding:16px}}</style></head><body><div class="btns"><button class="btn btn-p" onclick="window.print()">พิมพ์</button><button class="btn btn-c" onclick="window.close()">ปิด</button></div><div class="header"><div class="logo">AVIVA <span>Private</span></div><h2>ใบส่งงานผู้รับเหมา (สรุปงวดงานทั้งสัญญา)</h2></div><div class="meta"><div><b>โครงการ:</b> AVIVA Private</div><div><b>แปลง/ยูนิต:</b> ${instHouse.house_number}</div><div><b>ผู้รับเหมา:</b> ${instHouse.contractor ?? "—"}</div><div><b>วิศวกรควบคุม:</b> ${instHouse.site_engineer ?? "—"}</div><div><b>ราคาจ้างรวม:</b> ${baht0(contractTotal)}</div><div><b>จำนวนงวด:</b> ${rows2.length} งวด</div>${instHouse.contract_no ? `<div><b>เลขที่สัญญา:</b> ${instHouse.contract_no}</div>` : ""}${(instHouse.contract_start_date || instHouse.contract_end_date) ? `<div><b>ระยะสัญญา:</b> ${instHouse.contract_start_date ? new Date(instHouse.contract_start_date).toLocaleDateString("th-TH") : "—"} ถึง ${instHouse.contract_end_date ? new Date(instHouse.contract_end_date).toLocaleDateString("th-TH") : "—"}</div>` : ""}</div><table><thead><tr><th style="width:5%">งวด</th><th>ชื่องาน</th><th style="width:10%">ยอดเบิก</th><th style="width:9%">VAT 7%</th><th style="width:9%">หัก Retention</th><th style="width:9%">หัก ณ ที่จ่าย</th><th style="width:8%">ค่าปรับ</th><th style="width:11%">ยอดสุทธิ</th><th style="width:11%">สะสมจ่ายแล้ว</th><th style="width:10%">สถานะ</th></tr></thead><tbody>${bodyRows}</tbody><tfoot><tr><td colspan="2" style="text-align:center">รวมทั้งสัญญา</td><td style="text-align:right">${baht0(contractTotal)}</td><td style="text-align:right">${baht0(totVat)}</td><td colspan="3"></td><td style="text-align:right">${baht0(totNet)}</td><td colspan="2"></td></tr></tfoot></table><p class="note">* VAT 7% = ภาษีมูลค่าเพิ่มของยอดเบิก (สำหรับใบกำกับภาษีผู้รับเหมา) · ยอดสุทธิ = ยอดเบิก − เงินประกันผลงาน (Retention) − หัก ณ ที่จ่าย − ค่าปรับล่าช้า</p><div class="sig-row"><div class="sig"><div class="sig-line"></div><div class="sig-role">ผู้ควบคุมงาน (ตรวจรับงาน)</div><div class="sig-name">(${instHouse.site_engineer ?? "..................................."})</div></div><div class="sig"><div class="sig-line"></div><div class="sig-role">ผู้บริหารโครงการ (อนุมัติจ่าย)</div><div class="sig-name">(...................................)</div></div></div><p style="margin-top:16px;font-size:10px;color:#bbb;text-align:center">จัดทำโดยระบบ AVIVA ONE · วันที่พิมพ์ ${dateStr}</p></body></html>`);
    w.document.close();
  };

  const printRejectionNotice = (inst: Installment) => {
    if (!instHouse) return;
    const dateStr = new Date().toLocaleDateString("th-TH", { year: "numeric", month: "long", day: "numeric" });
    const instInsps = inspections.filter(i => i.contractor_installment_id === inst.id);
    const failItems = instInsps.filter(i => i.result === "fail");
    const rows = failItems.map(i => `<tr><td>${i.work_item_name}</td><td style="color:#c0392b;font-weight:bold">✗ ไม่ผ่าน</td><td>${i.note ?? "—"}</td></tr>`).join("");
    const w = window.open("", "_blank");
    if (!w) return;
    w.document.write(`<!DOCTYPE html><html lang="th"><head><meta charset="UTF-8"><title>หนังสือแจ้งข้อบกพร่อง — ${inst.name}</title><style>*{box-sizing:border-box}body{font-family:"IBM Plex Sans Thai","Noto Sans Thai",Arial,sans-serif;margin:0;padding:32px;font-size:13px;color:#1a1a1a}.header{border-bottom:3px solid #c0392b;padding-bottom:16px;margin-bottom:20px}.logo{font-size:20px;font-weight:900;color:#1E4A35;letter-spacing:2px}.logo span{color:#D4AF37}h2{font-size:15px;font-weight:700;margin:6px 0 0;color:#c0392b}.meta{font-size:11px;color:#666;margin-top:4px}table{width:100%;border-collapse:collapse;font-size:12px;margin:12px 0}th{background:#c0392b;color:#fff;padding:8px;text-align:left;font-size:11px}td{padding:7px 8px;border-bottom:1px solid #eee}.box{background:#fff5f5;border:1px solid #f5c6c6;border-radius:8px;padding:12px;margin:10px 0;display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:12px}.reason-box{background:#fff8e1;border:1px solid #ffe082;border-radius:8px;padding:12px;margin:10px 0}.sig-row{display:flex;gap:32px;margin-top:48px;padding-top:16px;border-top:1px solid #eee}.sig{flex:1;text-align:center}.sig-line{border-top:1px solid #555;margin:40px 0 6px}.sig-role{font-size:11px;color:#444;font-weight:600}.btns{position:fixed;top:16px;right:16px;display:flex;gap:8px}.btn{padding:8px 16px;border-radius:8px;border:none;font-size:13px;cursor:pointer;font-weight:600}.btn-p{background:#c0392b;color:#fff}.btn-c{background:#eee;color:#333}@media print{.btns{display:none!important}}</style></head><body><div class="btns"><button class="btn btn-p" onclick="window.print()">พิมพ์</button><button class="btn btn-c" onclick="window.close()">ปิด</button></div><div class="header"><div class="logo">AVIVA <span>Private</span></div><h2>หนังสือแจ้งข้อบกพร่อง (Defect Notice)</h2><div class="meta">โครงการ AVIVA Private &nbsp;·&nbsp; วันที่: ${dateStr}</div></div><div class="box"><div><b>ยูนิต:</b> ${instHouse.house_number}</div><div><b>ผู้รับเหมา:</b> ${instHouse.contractor ?? "—"}</div><div><b>งวดงาน:</b> ${inst.name}</div><div><b>มูลค่างวด:</b> ฿${inst.amount.toLocaleString("th-TH")}</div></div>${inst.rejection_reason ? `<div class="reason-box"><b>เหตุผลที่ปฏิเสธ:</b><p style="margin:6px 0 0;color:#795548">${inst.rejection_reason}</p></div>` : ""}<p style="font-size:12px;margin:16px 0 4px;font-weight:700">รายการงานที่ไม่ผ่านการตรวจ (${failItems.length} รายการ)</p><table><thead><tr><th>รายการงาน</th><th>ผล</th><th>หมายเหตุ/เหตุผล</th></tr></thead><tbody>${rows || "<tr><td colspan='3' style='text-align:center;color:#999'>ไม่มีรายการที่ระบุ</td></tr>"}</tbody></table><p style="font-size:12px;color:#555;margin:16px 0">กรุณาแก้ไขรายการข้างต้นให้เรียบร้อยแล้วส่งตรวจซ้ำอีกครั้ง ภายใน 7 วันทำงาน นับจากวันที่ได้รับหนังสือฉบับนี้</p><div class="sig-row"><div class="sig"><div class="sig-line"></div><div class="sig-role">วิศวกรควบคุมงาน</div></div><div class="sig"><div class="sig-line"></div><div class="sig-role">ผู้จัดการโครงการ</div></div><div class="sig"><div class="sig-line"></div><div class="sig-role">ผู้รับเหมา (รับทราบ)</div></div></div><p style="margin-top:20px;font-size:10px;color:#bbb;text-align:center">จัดทำโดยระบบ AVIVA ONE</p></body></html>`);
    w.document.close();
  };

  const printDailyReport = async () => {
    const w = window.open("", "_blank");
    if (!w) return;
    w.document.write('<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body style="font-family:sans-serif;padding:24px;color:#666">กำลังเตรียมรายงาน...</body></html>');
    const signedPhotos: Record<string, string> = {};
    await Promise.all([...new Set(reports.map(r => r.photo_url).filter(Boolean) as string[])].map(async (purl) => { const u = await toSignedUrl(purl); if (u) signedPhotos[purl] = u; }));
    const dateStr = new Date().toLocaleDateString("th-TH", { year: "numeric", month: "long", day: "numeric" });
    const uniqueHouseIds = new Set(reports.map(r => r.house_id)).size;
    const avgProgress = reports.length > 0 ? Math.round(reports.reduce((s, r) => s + r.progress, 0) / reports.length) : 0;
    const rows = reports.map(r => {
      const house = houses.find(h => h.id === r.house_id);
      const d = new Date(r.created_at).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "2-digit" });
      const t = new Date(r.created_at).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" });
      const purl = r.photo_url ? signedPhotos[r.photo_url] : null;
      const photo = purl ? `<img src="${purl}" style="width:52px;height:52px;object-fit:cover;border-radius:5px;border:1px solid #ddd;" />` : "—";
      return `<tr><td style="white-space:nowrap">${d}<br><span style="color:#888;font-size:10px">${t}</span></td><td style="font-weight:600">${house?.house_number ?? "—"}</td><td>${r.work_type ?? "—"}</td><td>${r.work_detail ?? "—"}</td><td style="text-align:center;font-weight:700">${r.progress ?? 0}%</td><td style="color:#c0392b">${r.issue || "—"}</td><td style="text-align:center">${r.reported_by ?? "—"}</td><td style="text-align:center">${photo}</td></tr>`;
    }).join("");
    w.document.open();
    w.document.write(`<!DOCTYPE html><html lang="th"><head><meta charset="UTF-8"><title>รายงานประจำวัน — ฝ่ายก่อสร้าง</title><style>*{box-sizing:border-box}body{font-family:'IBM Plex Sans Thai','Noto Sans Thai',Arial,sans-serif;margin:0;padding:32px;font-size:12px;color:#1a1a1a}.header{border-bottom:3px solid #1E4A35;padding-bottom:12px;margin-bottom:16px}.logo{font-size:20px;font-weight:900;color:#1E4A35;letter-spacing:2px}.logo span{color:#D4AF37}h2{font-size:15px;font-weight:700;margin:4px 0 0;color:#333}.meta{font-size:11px;color:#666;margin-top:4px}.summary{display:flex;gap:12px;margin:12px 0 16px}.sb{background:#f5f5f5;border-radius:8px;padding:10px 14px;flex:1;border-left:3px solid #1E4A35}.sb .num{font-size:20px;font-weight:900;color:#1E4A35}.sb .lbl{font-size:10px;color:#666;margin-top:2px}table{width:100%;border-collapse:collapse;font-size:11px}thead tr{background:#1E4A35}th{color:#D4AF37;padding:7px 8px;text-align:left;font-size:11px;font-weight:600}td{padding:6px 8px;border-bottom:1px solid #eee;vertical-align:top}tr:nth-child(even) td{background:#fafafa}.footer{margin-top:36px;display:flex;justify-content:space-between;align-items:flex-end}.sig{text-align:center;width:200px}.sig-line{border-top:1px solid #555;margin:48px 0 6px}.sig-name{font-size:11px;color:#555}.btns{position:fixed;top:16px;right:16px;display:flex;gap:8px}.btn{padding:8px 16px;border-radius:8px;border:none;font-size:13px;cursor:pointer;font-weight:600}.btn-p{background:#1E4A35;color:#D4AF37}.btn-c{background:#eee;color:#333}@media print{.btns{display:none!important}body{padding:20px}}</style></head><body><div class="btns"><button class="btn btn-p" onclick="window.print()">พิมพ์</button><button class="btn btn-c" onclick="window.close()">ปิด</button></div><div class="header"><div class="logo">AVIVA <span>Private</span></div><h2>รายงานประจำวัน — ฝ่ายก่อสร้าง</h2><div class="meta">วันที่พิมพ์: ${dateStr}</div></div><div class="summary"><div class="sb"><div class="num">${reports.length}</div><div class="lbl">รายการทั้งหมด</div></div><div class="sb"><div class="num">${uniqueHouseIds}</div><div class="lbl">ยูนิตที่รายงาน</div></div><div class="sb"><div class="num">${avgProgress}%</div><div class="lbl">เฉลี่ยความคืบหน้า</div></div></div><table><thead><tr><th>วันที่/เวลา</th><th>ยูนิต</th><th>ประเภทงาน</th><th>รายละเอียดงาน</th><th style="text-align:center">คืบหน้า</th><th>ปัญหา/หมายเหตุ</th><th style="text-align:center">ผู้รายงาน</th><th style="text-align:center">รูป</th></tr></thead><tbody>${rows}</tbody></table><div class="footer"><div style="font-size:11px;color:#aaa">จัดทำโดยระบบ AVIVA ONE — ${dateStr}</div><div class="sig"><div class="sig-line"></div><div class="sig-name">ผู้จัดทำรายงาน</div><div style="color:#aaa;font-size:10px;margin-top:2px">(...............................................)</div></div></div></body></html>`);
    w.document.close();
  };

  const printInstReport = () => {
    if (!instHouse) return;
    const dateStr = new Date().toLocaleDateString("th-TH", { year: "numeric", month: "long", day: "numeric" });
    const rows = installments.map(inst => {
      const tasks = instTasks.filter(t => t.installment_id === inst.id);
      const done = tasks.filter(t => t.is_complete).length;
      const statusTh: Record<string,string> = { pending: "รอดำเนินการ", in_review: "รออนุมัติ", approved: "อนุมัติแล้ว", paid: "เบิกแล้ว", rejected: "ปฏิเสธ" };
      return `<tr><td>${inst.installment_no}</td><td>${inst.name}</td><td>${done}/${tasks.length}</td><td>฿${inst.amount.toLocaleString("th-TH")}</td><td>${statusTh[inst.status] ?? inst.status}</td></tr>`;
    }).join("");
    const w = window.open("", "_blank");
    if (!w) return;
    w.document.write(`<!DOCTYPE html><html lang="th"><head><meta charset="UTF-8"><title>รายงานงวดงาน — ${instHouse.house_number}</title><style>*{box-sizing:border-box}body{font-family:'IBM Plex Sans Thai','Noto Sans Thai',Arial,sans-serif;margin:0;padding:32px;font-size:13px;color:#1a1a1a}.header{border-bottom:3px solid #1E4A35;padding-bottom:12px;margin-bottom:16px}.logo{font-size:18px;font-weight:900;color:#1E4A35;letter-spacing:2px}.logo span{color:#D4AF37}h2{font-size:14px;font-weight:700;margin:4px 0 0;color:#333}.meta{font-size:11px;color:#666;margin-top:4px}table{width:100%;border-collapse:collapse;font-size:12px;margin-top:12px}thead tr{background:#1E4A35}th{color:#D4AF37;padding:7px 8px;text-align:left;font-size:11px}td{padding:6px 8px;border-bottom:1px solid #eee}tr:nth-child(even) td{background:#fafafa}.btns{position:fixed;top:16px;right:16px;display:flex;gap:8px}.btn{padding:8px 16px;border-radius:8px;border:none;font-size:13px;cursor:pointer;font-weight:600}.btn-p{background:#1E4A35;color:#D4AF37}.btn-c{background:#eee;color:#333}@media print{.btns{display:none!important}body{padding:20px}}</style></head><body><div class="btns"><button class="btn btn-p" onclick="window.print()">พิมพ์</button><button class="btn btn-c" onclick="window.close()">ปิด</button></div><div class="header"><div class="logo">AVIVA <span>Private</span></div><h2>รายงานงวดงาน — ${instHouse.house_number}</h2><div class="meta">วันที่พิมพ์: ${dateStr} · ผู้รับเหมา: ${instHouse.contractor ?? "—"} · วิศวกร: ${instHouse.site_engineer ?? "—"}</div></div><table><thead><tr><th>งวดที่</th><th>ชื่องวด</th><th>เช็คลิสต์</th><th>มูลค่า</th><th>สถานะ</th></tr></thead><tbody>${rows}</tbody></table></body></html>`);
    w.document.close();
  };

  const uploadTaskPhoto = async (task: InstTask, files: File[]) => {
    if (!files.length) return;
    setUploadingTask(task.id);
    const newUrls = await uploadPhotos("installment-photos", `tasks/${task.id}`, files);
    if (!newUrls.length) { setUploadingTask(null); setToast({ msg: "อัปโหลดรูปไม่สำเร็จ", type: "error" }); return; }
    const merged = [...(task.photo_urls ?? []), ...newUrls];
    await supabase.from("installment_tasks").update({ photo_urls: merged, photo_url: merged[0] }).eq("id", task.id);
    setInstTasks(prev => prev.map(t => t.id === task.id ? { ...t, photo_urls: merged, photo_url: merged[0] } : t));
    setUploadingTask(null);
    setToast({ msg: `อัปโหลดรูปสำเร็จ ${newUrls.length} รูป`, type: "success" });
  };

  const counts = {
    all: houses.length,
    complete: houses.filter(h => consState(h) === "complete").length,
    building: houses.filter(h => consState(h) === "building").length,
    delayed: houses.filter(h => consState(h) === "delayed").length,
    not_started: houses.filter(h => consState(h) === "not_started").length,
  };
  const overallProgress = useMemo(
    () => houses.length ? Math.round(houses.reduce((s, h) => s + h.progress, 0) / houses.length) : 0,
    [houses]
  );
  const filtered = useMemo(
    () => filterStatus === "all" ? houses : houses.filter(h => consState(h) === filterStatus),
    [houses, filterStatus]
  );
  const openDefects = defects.filter(d => d.status === "Open").length;
  const reporterNames = [...new Set(reports.filter(r => r.reported_by).map(r => r.reported_by as string))];

  const addTask = async (inst: Installment, taskName: string) => {
    if (!taskName.trim()) return;
    const existing = instTasks.filter(t => t.installment_id === inst.id);
    const { data } = await supabase.from("installment_tasks").insert({
      installment_id: inst.id,
      task_no: existing.length + 1,
      task_name: taskName.trim(),
      is_complete: false,
      photo_url: null,
      notes: null,
    }).select().single();
    if (data) {
      setInstTasks(prev => [...prev, data as InstTask]);
      setNewTaskInputs(prev => ({ ...prev, [inst.id]: "" }));
    }
  };

  const removeTask = async (taskId: string) => {
    if (!confirm("ลบรายการงานนี้พร้อมรูป? ลบแล้วกู้คืนไม่ได้")) return;
    // ลบที่ server — เบราว์เซอร์ไม่มีสิทธิ์ลบแถวและไฟล์จริง
    const res = await authFetch("/api/photos/delete", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "installment_task", id: taskId }),
    }).catch(() => null);
    if (!res?.ok) {
      const d = await res?.json().catch(() => null);
      setToast({ msg: d?.error ?? "ลบรายการงานไม่สำเร็จ", type: "error" });
      return;
    }
    setInstTasks(prev => prev.filter(t => t.id !== taskId));
  };

  const sendAiMessage = async () => {
    const q = aiInput.trim();
    if (!q || aiLoading) return;
    setAiMessages(prev => [...prev, { role: "user", content: q }]);
    setAiInput("");
    setAiLoading(true);
    const ctx = `ข้อมูลฝ่ายก่อสร้าง AVIVA Private: ยูนิตทั้งหมด ${houses.length} หน่วย | เสร็จแล้ว ${counts.complete} | กำลังก่อสร้าง ${counts.building} | ล่าช้า ${counts.delayed} | ยังไม่เริ่ม ${counts.not_started} | ความคืบหน้าเฉลี่ย ${overallProgress}% | Defect เปิดอยู่ ${openDefects} รายการ | มีลูกค้าจอง ${customerPlots.size} หน่วย`;
    try {
      const res = await fetch("/api/ai-chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: q, context: ctx }) });
      const d = await res.json();
      setAiMessages(prev => [...prev, { role: "assistant", content: d.reply ?? "ขออภัย เกิดข้อผิดพลาด" }]);
    } catch {
      setAiMessages(prev => [...prev, { role: "assistant", content: "ขออภัย ไม่สามารถเชื่อมต่อได้ในขณะนี้" }]);
    }
    setAiLoading(false);
  };

  const openEditReport = (report: Report, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingReport(report);
    setSelectedHouse(null);
    setForm({ house_id: report.house_id, work_detail: report.work_detail, progress: String(report.progress), issue: report.issue ?? "", new_status: "in_progress", reported_by: report.reported_by ?? "", work_type: report.work_type ?? "งานตรวจสอบ" });
    setDailyPhotos([]);
    const urls = report.photo_urls?.length ? report.photo_urls : (report.photo_url ? [report.photo_url] : []);
    setDailyExistingUrls(urls);
    // เติมช่องว่างให้ครบจำนวนรูปเสมอ — รายงานเก่าที่ยังไม่มีคำอธิบายจะได้ช่องเปล่าให้กรอก
    setDailyExistingCaptions(urls.map((_, i) => report.photo_captions?.[i] ?? ""));
    setDailyCaptions([]);
    setShowModal(true);
  };

  const openEditHouse = (house: House) => {
    setEditingHouse(house);
    setHouseForm({ house_number: house.house_number, contractor: house.contractor ?? "", phase: house.phase ?? "", delayed_days: String(house.delayed_days ?? 0), status: asConstructionStatus(house.construction_status), progress: String(house.progress), planned_completion_date: house.planned_completion_date ?? "", site_engineer: house.site_engineer ?? "", contract_no: house.contract_no ?? "", contract_start_date: house.contract_start_date ?? "", contract_end_date: house.contract_end_date ?? "" });
    setShowHouseEditModal(true);
  };

  const openDefectModal = (house: House) => {
    setDefectHouse(house);
    setDefectForm({ house_id: house.id, defect_category: "งานสี", description: "", severity: "medium", assigned_to: "", due_date: "", installment_no: "" });
    setShowDefectModal(true);
  };

  const handleSaveHouse = async () => {
    if (!editingHouse) return;
    setSaving(true);
    await supabase.from("houses").update({ house_number: houseForm.house_number, contractor: houseForm.contractor, phase: houseForm.phase, delayed_days: Number(houseForm.delayed_days) || 0, construction_status: houseForm.status, progress: Number(houseForm.progress) || 0, planned_completion_date: houseForm.planned_completion_date || null, site_engineer: houseForm.site_engineer || null, contract_no: houseForm.contract_no || null, contract_start_date: houseForm.contract_start_date || null, contract_end_date: houseForm.contract_end_date || null, updated_at: new Date().toISOString() }).eq("id", editingHouse.id);
    setSaving(false);
    setShowHouseEditModal(false);
    setEditingHouse(null);
    fetchData();
  };

  const handleSave = async () => {
    if (!form.work_detail) return;
    setSaving(true);
    let reportId = editingReport?.id ?? null;
    if (editingReport) {
      await supabase.from("construction_reports").update({ work_detail: form.work_detail, work_type: form.work_type, progress: Number(form.progress) || 0, issue: form.issue, updated_at: new Date().toISOString() }).eq("id", editingReport.id);
      await supabase.from("houses").update({ progress: Number(form.progress) || 0, construction_status: form.new_status }).eq("id", editingReport.house_id);
    } else {
      if (!form.house_id) { setSaving(false); return; }
      const { data: inserted } = await supabase.from("construction_reports").insert({ house_id: form.house_id, work_detail: form.work_detail, work_type: form.work_type, progress: Number(form.progress) || 0, issue: form.issue, reported_by: form.reported_by || null }).select().single();
      reportId = (inserted as Report | null)?.id ?? null;
      await supabase.from("houses").update({ progress: Number(form.progress) || 0, construction_status: form.new_status }).eq("id", form.house_id);
      // Send LINE notification for new construction report
      await notifyActivityLine(
        "ฝ่ายก่อสร้าง",
        `รายงานก่อสร้าง: ${form.work_type || "งานอื่น"}`,
        `${form.reported_by || "วิศวกร"} · ${new Date().toLocaleDateString("th-TH")}${form.work_detail ? ` — ${form.work_detail.substring(0, 50)}` : ""}`,
        "/construction"
      ).catch(err => console.error("[Construction] LINE notify failed:", err));
    }
    if (reportId && (dailyPhotos.length > 0 || editingReport)) {
      setUploadingDailyPhoto(true);
      const newUrls = await uploadPhotos("construction-daily-photos", `daily/${reportId}`, dailyPhotos);
      const merged = [...dailyExistingUrls, ...newUrls];
      // คำอธิบายต้องยาวเท่ารูปพอดี และเรียงลำดับเดียวกัน ไม่งั้นจะไปติดผิดรูป
      // รูปใหม่ที่อัปไม่สำเร็จจะไม่อยู่ใน newUrls จึงตัดคำอธิบายให้เหลือเท่าที่อัปได้จริง
      const mergedCaptions = [
        ...merged.map((_, i) => (i < dailyExistingUrls.length ? (dailyExistingCaptions[i] ?? "") : "")),
      ];
      newUrls.forEach((_, i) => { mergedCaptions[dailyExistingUrls.length + i] = dailyCaptions[i] ?? ""; });
      await supabase.from("construction_reports").update({
        photo_urls: merged,
        photo_url: merged[0] ?? null,
        photo_captions: mergedCaptions.some(c => c.trim()) ? mergedCaptions : null,
      }).eq("id", reportId);
      if (newUrls.length) setToast({ msg: `อัปโหลดรูปสำเร็จ ${newUrls.length} รูป`, type: "success" });
      setUploadingDailyPhoto(false);
    }
    setSaving(false);
    setShowModal(false);
    setSelectedHouse(null);
    setEditingReport(null);
    setDailyPhotos([]);
    setDailyExistingUrls([]);
    setDailyCaptions([]);
    setDailyExistingCaptions([]);
    fetchData();
  };

  const handleSaveDefect = async () => {
    if (!defectForm.description || !defectForm.house_id) return;
    setSaving(true);
    await supabase.from("defects").insert({ house_id: defectForm.house_id, defect_category: defectForm.defect_category, description: defectForm.description, status: "Open", severity: defectForm.severity, assigned_to: defectForm.assigned_to || null, due_date: defectForm.due_date || null, installment_no: defectForm.installment_no ? Number(defectForm.installment_no) : null });
    setSaving(false);
    setShowDefectModal(false);
    setDefectHouse(null);
    setDefectForm({ house_id: "", defect_category: "งานสี", description: "", severity: "medium", assigned_to: "", due_date: "", installment_no: "" });
    fetchData();
  };

  const updateDefectStatus = async (id: string, newStatus: string) => {
    const update: Record<string, string> = { status: newStatus };
    if (newStatus === "Resolved") update.resolved_at = new Date().toISOString();
    await supabase.from("defects").update(update).eq("defect_id", id);
    fetchData();
  };

  const handleSubmitPR = async () => {
    const validItems = prItems.filter(it => it.name.trim());
    if (!prForm.supplier_name || validItems.length === 0) return;
    setSavingPR(true);
    const itemsData = validItems.map(it => ({
      name: it.name.trim(),
      qty: Number(it.qty) || 1,
      unit: it.unit || "ชิ้น",
      unit_price: Number(it.unit_price) || 0,
    }));
    const totalAmount = itemsData.reduce((s, it) => s + it.qty * it.unit_price, 0);
    const byName = user?.full_name ?? user?.email ?? "Unknown";
    const docNum = await generateDocNumber("PO");
    const houseObj = houses.find(h => h.id === prForm.house_id);
    const houseLabel = houseObj ? `หน้างาน ${houseObj.house_number}` : "";
    const { data: po } = await supabase.from("purchase_orders").insert({
      project_id: PROJECT_ID,
      po_number: docNum,
      supplier_name: prForm.supplier_name,
      items: itemsData,
      total_amount: totalAmount,
      status: "pending",
      requested_by: byName,
      notes: prForm.notes || null,
      house_id: prForm.house_id || null,
      category: prForm.category,
    }).select().single();
    if (po) {
      // แนบใบเสนอราคา/เอกสารร้านค้าเข้ากับ PO (ให้ผู้บริหารเปิดดูตอนอนุมัติ)
      if (prFiles.length) {
        const urls = await uploadPhotos("document-attachments", `entity-docs/purchase_order/${(po as PurchaseOrder).id}/${Date.now()}`, prFiles,
          { onFail: f => setToast({ msg: uploadFailText(f), type: "error" }) });
        for (let i = 0; i < urls.length; i++) {
          await attachDocumentToEntity("purchase_order", (po as PurchaseOrder).id, urls[i], prFiles[i]?.name ?? `เอกสาร-${i + 1}`, byName);
        }
      }
      const slaDue = calcSlaDueAt("Material_Purchase");
      const docIndexFull = `${docNum} | ${houseLabel ? houseLabel + " · " : ""}[${prForm.category}] จัดซื้อจาก ${prForm.supplier_name} | โดย ${byName}`;
      await supabase.from("approval_logs").insert({
        workflow_type: "Material_Purchase",
        source_doc_index: docIndexFull,
        source_record_id: (po as PurchaseOrder).id,
        submitted_by_user_id: user?.id ?? null,
        current_approver_role: "manager",
        action_taken: "Pending",
        amount: totalAmount || null,
        sla_due_at: slaDue,
        assigned_to_name: "ผู้จัดการ",
      });
      await createWorkQueue({
        workflowType: "Material_Purchase",
        sourceRecordId: (po as PurchaseOrder).id,
        docIndex: docIndexFull,
        title: `อนุมัติจัดซื้อ: ${houseLabel ? houseLabel + " · " : ""}${prForm.supplier_name}`,
        amount: totalAmount || null,
        assignedRole: "manager",
        slaDueAt: slaDue,
      });
      await createNotification({
        type: "approval",
        title: `ขออนุมัติจัดซื้อ ${docNum}`,
        message: `จาก ${byName} · ${houseLabel ? houseLabel + " · " : ""}[${prForm.category}] ${prForm.supplier_name} ฿${totalAmount.toLocaleString("th-TH")} · ส่งให้ผู้จัดการพิจารณา`,
        from_dept: "ฝ่ายก่อสร้าง",
        to_dept: "ผู้บริหาร",
      });
      setPurchaseOrders(prev => [po as PurchaseOrder, ...prev]);
      setToast({ msg: `ส่งขออนุมัติ ${docNum} แล้ว ✓`, type: "success" });
    }
    setShowPRModal(false);
    setPrForm({ supplier_name: "", notes: "", house_id: "", category: DEFAULT_MATERIAL_CATEGORY });
    setPrItems([{ name: "", qty: "1", unit: "ชิ้น", unit_price: "0" }]);
    setPrFiles([]);
    setSavingPR(false);
  };

  const openSummaryModal = async () => {
    setLoadingSummary(true);
    const today = thaiDateStr();
    const { data: todayRpts } = await supabase
      .from("construction_reports")
      .select("*")
      .gte("created_at", `${today}T00:00:00`)
      .lte("created_at", `${today}T23:59:59`)
      .neq("work_type", "สรุปประจำวัน")
      .order("created_at").limit(300);
    const rpts = (todayRpts as Report[]) ?? [];
    const dailyText = rpts.length > 0
      ? rpts.map(r => {
          const h = houses.find(hh => hh.id === r.house_id);
          return `• ${h?.house_number ?? "—"}: ${r.work_detail}${r.work_type ? ` [${r.work_type}]` : ""} — ${r.progress}%${r.issue ? `\n  ⚠ ${r.issue}` : ""}`;
        }).join("\n")
      : "ไม่มีรายงานงานรายวันในวันนี้";
    const todayInsps = inspections.filter(i => i.inspected_at?.startsWith(today) && i.result !== "pending");
    const contractorText = todayInsps.length > 0
      ? installments.filter(inst => inspections.some(i => i.contractor_installment_id === inst.id && i.inspected_at?.startsWith(today))).map(inst => {
          const h = houses.find(hh => hh.id === inst.house_id);
          const ii = inspections.filter(i => i.contractor_installment_id === inst.id && i.inspected_at?.startsWith(today));
          const pass = ii.filter(i => i.result === "pass" || i.result === "acceptable").length;
          const fail = ii.filter(i => i.result === "fail").length;
          return `• ${h?.house_number ?? "—"} ${inst.name}: ผ่าน ${pass}/${ii.length}${fail > 0 ? ` (ไม่ผ่าน ${fail})` : ""}`;
        }).join("\n")
      : "ไม่มีการบันทึกตรวจงานผู้รับเหมาในวันนี้\n(กรุณาเพิ่มรายละเอียดในช่องด้านล่าง)";
    const openDefs = defects.filter(d => d.status === "Open");
    const problemsText = openDefs.length > 0
      ? `Defect เปิดอยู่ ${openDefs.length} รายการ:\n` + openDefs.slice(0, 5).map(d => {
          const h = houses.find(hh => hh.id === d.house_id);
          return `• ${h?.house_number ?? "—"}: ${d.description}`;
        }).join("\n") + (openDefs.length > 5 ? `\n... และอีก ${openDefs.length - 5} รายการ` : "")
      : "";
    setSummaryForm({ reporter: user?.full_name ?? "", contractor_summary: contractorText, daily_summary: dailyText, problems: problemsText, date: today });
    setSummaryPhotos([]);
    setLoadingSummary(false);
    setShowSummaryModal(true);
  };

  const printSummaryReport = () => {
    const dateStr = new Date(summaryForm.date + "T00:00:00").toLocaleDateString("th-TH", { year: "numeric", month: "long", day: "numeric" });
    const w = window.open("", "_blank");
    if (!w) return;
    const photoHtml = summaryPhotos.length
      ? `<div style="margin:16px 0;display:flex;flex-wrap:wrap;gap:8px">${summaryPhotos.map(f => `<img src="${URL.createObjectURL(f)}" style="max-width:48%;max-height:280px;border-radius:8px;border:1px solid #ddd;display:block" />`).join("")}</div>`
      : "";
    w.document.write(`<!DOCTYPE html><html lang="th"><head><meta charset="UTF-8"><title>รายงานสรุปประจำวัน — ฝ่ายก่อสร้าง</title><style>*{box-sizing:border-box}body{font-family:'IBM Plex Sans Thai','Noto Sans Thai',Arial,sans-serif;margin:0;padding:32px;font-size:13px;color:#1a1a1a}.header{border-bottom:3px solid #1E4A35;padding-bottom:12px;margin-bottom:20px}.logo{font-size:20px;font-weight:900;color:#1E4A35;letter-spacing:2px}.logo span{color:#D4AF37}h2{font-size:15px;font-weight:700;margin:4px 0 0;color:#333}.meta{font-size:11px;color:#666;margin-top:6px}.summary-bar{display:flex;gap:12px;background:#f9f9f9;border-radius:8px;padding:10px 14px;margin-bottom:20px;border-left:3px solid #1E4A35}.sb-item{flex:1}.sb-num{font-size:18px;font-weight:900;color:#1E4A35}.sb-lbl{font-size:10px;color:#888;margin-top:2px}section{margin-bottom:20px}h3{font-size:13px;font-weight:700;color:#1E4A35;border-bottom:1px solid #e0e0e0;padding-bottom:6px;margin-bottom:10px}pre{white-space:pre-wrap;font-family:inherit;font-size:12px;line-height:1.8;color:#333;margin:0;background:#fafafa;border-radius:6px;padding:10px}.footer{margin-top:36px;display:flex;justify-content:space-between;align-items:flex-end;border-top:1px solid #ddd;padding-top:16px}.sig{text-align:center;width:180px}.sig-line{border-top:1px solid #555;margin:48px 0 6px}.sig-name{font-size:11px;color:#555}.btns{position:fixed;top:16px;right:16px;display:flex;gap:8px}.btn{padding:8px 16px;border-radius:8px;border:none;font-size:13px;cursor:pointer;font-weight:600}.btn-p{background:#1E4A35;color:#D4AF37}.btn-c{background:#eee;color:#333}@media print{.btns{display:none!important}body{padding:20px}}</style></head><body><div class="btns"><button class="btn btn-p" onclick="window.print()">พิมพ์</button><button class="btn btn-c" onclick="window.close()">ปิด</button></div><div class="header"><div class="logo">AVIVA <span>Private</span></div><h2>รายงานสรุปประจำวัน — ฝ่ายก่อสร้าง</h2><div class="meta">วันที่: ${dateStr} &nbsp;·&nbsp; ผู้จัดทำ: ${summaryForm.reporter || "—"} &nbsp;·&nbsp; ความคืบหน้าเฉลี่ย: ${overallProgress}%</div></div><div class="summary-bar"><div class="sb-item"><div class="sb-num">${houses.length}</div><div class="sb-lbl">ยูนิตทั้งหมด</div></div><div class="sb-item"><div class="sb-num">${overallProgress}%</div><div class="sb-lbl">คืบหน้าเฉลี่ย</div></div><div class="sb-item"><div class="sb-num">${counts.complete}</div><div class="sb-lbl">เสร็จแล้ว</div></div><div class="sb-item"><div class="sb-num">${defects.filter(d=>d.status==="Open").length}</div><div class="sb-lbl">Defect เปิด</div></div></div><section><h3>งานตรวจผู้รับเหมา</h3><pre>${summaryForm.contractor_summary}</pre></section><section><h3>งานรายวัน</h3><pre>${summaryForm.daily_summary}</pre></section>${summaryForm.problems ? `<section><h3>ปัญหา / ข้อสังเกต</h3><pre>${summaryForm.problems}</pre></section>` : ""}${photoHtml}<div class="footer"><div style="font-size:11px;color:#aaa">จัดทำโดยระบบ AVIVA ONE — ${dateStr}</div><div class="sig"><div class="sig-line"></div><div class="sig-name">${summaryForm.reporter || "ผู้จัดทำรายงาน"}</div><div style="color:#aaa;font-size:10px;margin-top:2px">(...............................................)</div></div></div></body></html>`);
    w.document.close();
  };

  const submitSummaryReport = async () => {
    setSendingSummary(true);
    let photoUrls: string[] = [];
    if (summaryPhotos.length) {
      setUploadingSummaryPhoto(true);
      photoUrls = await uploadPhotos("construction-daily-photos", `daily/summary-${Date.now()}`, summaryPhotos);
      if (!photoUrls.length) setToast({ msg: "อัปโหลดรูปไม่สำเร็จ", type: "error" });
      setUploadingSummaryPhoto(false);
    }
    // Persist summary report to construction_reports table — 1 แถว/วัน (กดส่งซ้ำ = อัปเดตแถวเดิม ไม่สร้างซ้ำ)
    const sumDay = summaryForm.date || thaiDateStr();
    const payload = {
      work_type: "สรุปประจำวัน",
      work_detail: `[สรุป] ${summaryForm.contractor_summary}\n[รายวัน] ${summaryForm.daily_summary}${summaryForm.problems ? `\n[ปัญหา] ${summaryForm.problems}` : ""}`,
      progress: overallProgress,
      reported_by: summaryForm.reporter || null,
      photo_url: photoUrls[0] ?? null,
      photo_urls: photoUrls,
      issue: summaryForm.problems || null,
    };
    const { data: existingSummary } = await supabase
      .from("construction_reports")
      .select("id")
      .eq("work_type", "สรุปประจำวัน")
      .gte("created_at", `${sumDay}T00:00:00`)
      .lte("created_at", `${sumDay}T23:59:59`)
      .order("created_at", { ascending: false }).limit(300)
      .limit(1)
      .maybeSingle();
    if (existingSummary?.id) {
      await supabase.from("construction_reports").update(payload).eq("id", existingSummary.id);
    } else {
      await supabase.from("construction_reports").insert(payload);
    }
    const dateStr = new Date(summaryForm.date + "T00:00:00").toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" });
    // Send LINE notification for construction summary report
    await notifyActivityLine(
      "ฝ่ายก่อสร้าง",
      "รายงานสรุปประจำวัน — ฝ่ายก่อสร้าง",
      `${dateStr} · ${summaryForm.reporter || "วิศวกร"} · คืบหน้าเฉลี่ย ${overallProgress}%`,
      "/construction"
    );
    setSendingSummary(false);
    setShowSummaryModal(false);
    setSummaryPhotos([]);
    setToast({ msg: "ส่งรายงานสรุปให้ผู้บริหารแล้ว ✓", type: "success" });
  };

  return (
    <div className="min-h-screen bg-aviva-bg pb-24">
      <div className="sticky top-0 z-40 bg-aviva-bg/95 backdrop-blur-sm border-b border-aviva-gold/10 px-4 pt-12 pb-3">
        <div className="max-w-lg mx-auto">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <HardHat size={20} className="text-aviva-gold" />
              <div>
                <h1 className="text-xl font-bold text-aviva-text">ฝ่ายก่อสร้าง</h1>
                <p className="text-xs text-aviva-secondary">{loading ? "กำลังโหลด..." : `${houses.length} ยูนิต`}</p>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <Link href="/construction/plan"
                className="flex items-center gap-1 text-[11px] text-aviva-gold border border-aviva-gold/30 px-2 py-1.5 rounded-xl bg-aviva-gold/5 hover:bg-aviva-gold/10 transition-all">
                <CalendarRange size={11} /> แผนงาน
              </Link>
              <button onClick={openSummaryModal} disabled={loadingSummary}
                className="flex items-center gap-1 text-[11px] text-aviva-gold border border-aviva-gold/30 px-2 py-1.5 rounded-xl bg-aviva-gold/5 hover:bg-aviva-gold/10 transition-all disabled:opacity-50">
                {loadingSummary ? <Loader2 size={11} className="animate-spin" /> : <ClipboardList size={11} />}
                สรุปรายงาน
              </button>
              {part === "inspect" && (
                <button onClick={() => setShowAI(p => !p)} className={clsx("flex items-center gap-1.5 text-xs font-bold px-3 py-2 rounded-xl border transition-all", showAI ? "bg-aviva-gold text-aviva-bg border-aviva-gold" : "bg-aviva-card text-aviva-secondary border-aviva-gold/20")}>
                  <Bot size={14} /> AI
                </button>
              )}
              {part === "daily" && (
                <button onClick={() => { setSelectedHouse(null); setEditingReport(null); setForm({ house_id: "", work_detail: "", progress: "", issue: "", new_status: "in_progress", reported_by: "", work_type: "งานตรวจสอบ" }); setDailyPhotos([]); setDailyExistingUrls([]); setDailyCaptions([]); setDailyExistingCaptions([]); setShowModal(true); }}
                  className="flex items-center gap-1.5 bg-aviva-gold text-aviva-bg text-xs font-bold px-3 py-2 rounded-xl">
                  <Plus size={14} /> รายงาน
                </button>
              )}
            </div>
          </div>
          <div className="flex gap-1.5">
            <button onClick={() => setPart("inspect")} className={clsx("flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-xs font-semibold border transition-all", part === "inspect" ? "bg-aviva-gold text-aviva-bg border-aviva-gold" : "bg-aviva-card text-aviva-secondary border-aviva-gold/10")}><HardHat size={13} /> ตรวจงาน</button>
            <button onClick={() => setPart("daily")} className={clsx("flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-xs font-semibold border transition-all", part === "daily" ? "bg-aviva-gold text-aviva-bg border-aviva-gold" : "bg-aviva-card text-aviva-secondary border-aviva-gold/10")}><FileText size={13} /> รายวัน</button>
            <button onClick={() => setPart("purchase")} className={clsx("flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-xs font-semibold border transition-all", part === "purchase" ? "bg-aviva-gold text-aviva-bg border-aviva-gold" : "bg-aviva-card text-aviva-secondary border-aviva-gold/10")}>
              <ShoppingCart size={13} /> จัดซื้อ
            </button>
          </div>
        </div>
      </div>

      <div className="px-4 py-5 max-w-lg mx-auto space-y-5">
        <DeptBriefingPanel dept="construction" label="ฝ่ายก่อสร้าง" />
        <DeptAIChat dept="construction" label="AI ผู้จัดการฝ่ายก่อสร้าง" />
        {counts.delayed > 0 && (
          <button className="w-full text-left" onClick={() => { setPart("inspect"); setFilterStatus("delayed"); }}>
            <AIInsightPanel type="alert" priority="high" title={`มี ${counts.delayed} ยูนิตล่าช้ากว่าแผน`} message="กดเพื่อดูรายการยูนิตที่ล่าช้า — ควรตรวจสอบผู้รับเหมาและวางแผนเร่งงาน" />
          </button>
        )}
        {openDefects > 0 && (
          <button className="w-full text-left" onClick={() => { setPart("daily"); setTab("defects"); }}>
            <AIInsightPanel type="warning" priority="medium" title={`Defect เปิดอยู่ ${openDefects} รายการ`} message="กดเพื่อดูรายการ — ต้องดำเนินการแก้ไขก่อนส่งมอบบ้านให้ลูกค้า" />
          </button>
        )}

        <ConstructionSyncAlert projectId={PROJECT_ID} />

        <GlassCard gold className="p-4">
          <SectionHeader title="ภาพรวมการก่อสร้าง" />
          {houses.length === 0 ? (
            <p className="text-aviva-secondary text-sm text-center py-4">ยังไม่มีข้อมูลยูนิต</p>
          ) : (
            <>
              <ProgressBar label="ความคืบหน้าโดยรวม" value={overallProgress} sublabel={`${houses.length} ยูนิต`} />
              <div className="grid grid-cols-5 gap-1.5 mt-3">
                {filterBoxes.map(({ key, label, border, numColor }) => (
                  <button key={key} onClick={() => setFilterStatus(key)} className={clsx("rounded-xl border p-1.5 flex flex-col items-center gap-0.5 transition-all", border, filterStatus === key ? "ring-2 ring-aviva-gold/50 bg-aviva-gold/5" : "bg-aviva-bg/30")}>
                    <span className={clsx("text-base font-bold leading-none", numColor)}>{loading ? "—" : counts[key]}</span>
                    <span className="text-[8px] text-aviva-secondary leading-tight text-center">{label}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </GlassCard>

        {part === "inspect" && (
          <>
            {showAI && (
              <GlassCard className="p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <Bot size={15} className="text-aviva-gold" />
                  <p className="text-sm font-semibold text-aviva-text">AI ฝ่ายก่อสร้าง</p>
                  <p className="text-[10px] text-aviva-secondary ml-auto">ช่วยวิเคราะห์งานก่อสร้าง</p>
                </div>
                {aiMessages.length > 0 && (
                  <div className="space-y-2 max-h-52 overflow-y-auto">
                    {aiMessages.map((m, i) => (
                      <div key={i} className={clsx("rounded-xl px-3 py-2 text-xs leading-relaxed", m.role === "user" ? "bg-aviva-gold/20 text-aviva-gold ml-8 text-right" : "bg-aviva-bg text-aviva-text mr-8")}>{m.content}</div>
                    ))}
                    {aiLoading && <div className="bg-aviva-bg rounded-xl px-3 py-2 text-xs text-aviva-secondary mr-8">กำลังประมวลผล...</div>}
                  </div>
                )}
                {aiMessages.length === 0 && !aiLoading && (
                  <div className="text-xs text-aviva-secondary/60 space-y-1">
                    <p>ตัวอย่างคำถาม:</p>
                    {["ยูนิตไหนล่าช้าที่สุด?", "สรุปสถานะการก่อสร้างวันนี้", "Defect ที่ต้องแก้ไขด่วนมีอะไรบ้าง?"].map(q => (
                      <button key={q} onClick={() => setAiInput(q)} className="block text-aviva-gold hover:text-aviva-gold/80 underline text-left">{q}</button>
                    ))}
                  </div>
                )}
                <div className="flex gap-2">
                  <input type="text" value={aiInput} onChange={e => setAiInput(e.target.value)} onKeyDown={e => { if (e.key === "Enter") sendAiMessage(); }} placeholder="ถามเกี่ยวกับงานก่อสร้าง..." className="flex-1 bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2 text-xs text-aviva-text placeholder:text-aviva-secondary/40 outline-none focus:border-aviva-gold/50" />
                  <button aria-label="ส่ง" onClick={sendAiMessage} disabled={!aiInput.trim() || aiLoading} className="px-3 py-2 bg-aviva-gold text-aviva-bg rounded-xl disabled:opacity-40">
                    <Send size={13} />
                  </button>
                </div>
              </GlassCard>
            )}
            <div>
              <SectionHeader title={`ยูนิต (${filtered.length})`} subtitle="แตะยูนิตเพื่อดูงวดงานผู้รับเหมา" />
              {loading ? (
                <div className="grid grid-cols-4 gap-2">{[1,2,3,4].map(i => <div key={i} className="h-20 rounded-xl bg-aviva-card/50 animate-pulse" />)}</div>
              ) : filtered.length === 0 ? (
                <GlassCard className="p-8 text-center"><p className="text-aviva-secondary text-sm">ยังไม่มีข้อมูล</p></GlassCard>
              ) : (
                <div className="grid grid-cols-5 gap-1.5">
                  {filtered.map(house => {
                    const isSelected = instHouse?.id === house.id;
                    const hasCustomer = house.plot_number != null && customerPlots.has(house.plot_number);
                    const cs = consState(house);
                    const statusBorder = cs === "complete" ? "border-green-400/80"
                      : cs === "delayed" ? "border-red-500/70"
                      : cs === "building" ? "border-sky-400/60"
                      : "border-gray-500/40";
                    const barColor = cs === "complete" ? "bg-green-400"
                      : cs === "delayed" ? "bg-red-500"
                      : cs === "building" ? "bg-sky-400"
                      : "bg-gray-500";
                    const pct = house.progress ?? 0;
                    const calcDelay = computedDelayDays(house);
                    return (
                      <button key={house.id} onClick={() => fetchInstallments(house)} title={calcDelay > 0 ? `ล่าช้า ${calcDelay} วัน (คำนวณจากกำหนดเสร็จ)` : undefined} className={clsx("relative rounded-xl border-2 p-2 flex flex-col items-center gap-1 transition-all active:scale-95", isSelected ? "bg-aviva-gold border-aviva-gold" : `bg-aviva-card ${statusBorder}`)}>
                        {hasCustomer && !isSelected && (
                          <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-aviva-gold border border-aviva-bg" />
                        )}
                        <span className={clsx("text-sm font-black leading-none", isSelected ? "text-aviva-bg" : "text-aviva-gold")}>{(house.house_model ?? "A").charAt(0)}{house.plot_number ?? 0}</span>
                        <div className={clsx("w-full h-1 rounded-full overflow-hidden", isSelected ? "bg-aviva-bg/20" : "bg-aviva-bg")}>
                          <div className={clsx("h-full rounded-full transition-all", isSelected ? "bg-aviva-bg" : barColor)} style={{ width: `${pct}%` }} />
                        </div>
                        <span className={clsx("text-[9px] font-bold leading-none", isSelected ? "text-aviva-bg/80" : "text-aviva-secondary")}>{pct}%</span>
                      </button>
                    );
                  })}
                </div>
              )}
              {!loading && filtered.length > 0 && (
                <div className="flex items-center gap-3 mt-2 flex-wrap text-[9px] text-aviva-secondary/60">
                  <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded border-2 border-green-400/80 bg-aviva-card inline-block" />เสร็จแล้ว</span>
                  <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded border-2 border-sky-400/60 bg-aviva-card inline-block" />กำลังก่อสร้าง</span>
                  <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded border-2 border-red-500/70 bg-aviva-card inline-block" />ล่าช้า</span>
                  <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded border-2 border-gray-500/40 bg-aviva-card inline-block" />ยังไม่เริ่ม</span>
                  <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-aviva-gold inline-block" />มีลูกค้า</span>
                </div>
              )}
            </div>

            {instHouse && (
              <div ref={instPanelRef} className="space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-bold text-aviva-text">{houseLabel(instHouse)}</p>
                    {(computedDelayDays(instHouse) > 0 || (instHouse.delayed_days ?? 0) > 0) && (
                      <p className="text-[11px] text-red-400 mt-0.5">
                        {computedDelayDays(instHouse) > 0 && <>ล่าช้า {computedDelayDays(instHouse)} วัน (คำนวณจากกำหนดเสร็จ)</>}
                        {computedDelayDays(instHouse) > 0 && (instHouse.delayed_days ?? 0) > 0 && " · "}
                        {(instHouse.delayed_days ?? 0) > 0 && <>บันทึกเอง {instHouse.delayed_days} วัน</>}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button onClick={() => openDefectModal(instHouse)} aria-label="บัญชีข้อบกพร่อง" className="p-1.5 rounded-xl border border-orange-400/30 text-orange-400 bg-orange-400/5"><Bug size={13} /></button>
                    <button onClick={() => openEditHouse(instHouse)} aria-label="แก้ไข" className="p-1.5 rounded-xl border border-aviva-gold/20 text-aviva-secondary bg-aviva-bg/50"><Pencil size={13} /></button>
                    <button onClick={printInstallmentSummary} aria-label="ใบส่งงวดงาน" className="flex items-center gap-1 text-[11px] text-aviva-gold border border-aviva-gold/30 px-2 py-1.5 rounded-xl"><Printer size={12} /> ใบส่งงวดงาน</button>
                    <button onClick={printInstReport} aria-label="พิมพ์ตารางงวด" className="flex items-center gap-1 text-[11px] text-aviva-secondary border border-aviva-gold/20 px-2 py-1.5 rounded-xl"><Printer size={12} /></button>
                    <button onClick={() => { setInstHouse(null); setHouseCustomer(null); }} aria-label="ปิด" className="p-1.5 rounded-xl border border-aviva-gold/20 text-aviva-secondary"><X size={13} /></button>
                  </div>
                </div>

                {houseCustomer && (
                  <div className="bg-blue-500/10 border border-blue-500/30 rounded-2xl p-3">
                    <p className="text-[10px] text-blue-400 font-semibold mb-1.5">ข้อมูลลูกค้า</p>
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm font-bold text-aviva-text">{houseCustomer.customer_name}</p>
                        {/* PDPA: ฝ่ายก่อสร้างเห็นเบอร์แบบปิดบัง เฉพาะฝ่ายขาย/บริหารเห็นเต็ม */}
                        <p className="text-xs text-aviva-gold font-medium mt-0.5">{(user?.isManager || user?.department === "ฝ่ายขาย") ? houseCustomer.phone : maskPhone(houseCustomer.phone)}</p>
                      </div>
                      <span className="text-[10px] bg-aviva-bg px-2 py-1 rounded-full text-aviva-secondary">
                        {({ Booking: "จอง", Contract: "ทำสัญญา", "Loan Approved": "อนุมัติสินเชื่อ", "Closed Deal": "โอนแล้ว", "Not Interested": "ไม่สนใจแล้ว", Unreachable: "ติดต่อไม่ได้" } as Record<string, string>)[houseCustomer.status] ?? houseCustomer.status}
                      </span>
                    </div>
                    {houseCustomer.loan_approved_date && (
                      <p className="text-[10px] text-green-400 mt-1.5">🏦 กู้ผ่านแล้ว {new Date(houseCustomer.loan_approved_date).toLocaleDateString("th-TH", { day: "numeric", month: "short" })}</p>
                    )}
                    {houseCustomer.delivery_date && (
                      <p className="text-[10px] text-aviva-gold mt-0.5">🏠 นัดส่งมอบ {new Date(houseCustomer.delivery_date).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" })}</p>
                    )}
                    {houseCustomer.notes && (
                      <p className="text-[10px] text-aviva-secondary/70 mt-1.5 leading-relaxed line-clamp-2">{houseCustomer.notes}</p>
                    )}
                  </div>
                )}

                {!loadingInst && user?.isAdmin && (
                  <InstallmentSplitPanel key={instHouse.id} installments={installments.filter(i => i.house_id === instHouse.id)} onApply={applyInstallmentSplit} />
                )}

                {loadingInst ? (
                  [1,2,3].map(i => <div key={i} className="h-14 rounded-2xl bg-aviva-card/50 animate-pulse" />)
                ) : (
                  installments.map(inst => {
                    const tasks = instTasks.filter(t => t.installment_id === inst.id);
                    const doneCount = tasks.filter(t => t.is_complete).length;
                    const isExpanded = expandedInst === inst.id;
                    const sc = instStatusConfig[inst.status] ?? instStatusConfig["pending"];
                    return (
                      <GlassCard key={inst.id} dataFocus={inst.id} className="p-3">
                        <button className="w-full flex items-center justify-between gap-2" onClick={() => setExpandedInst(isExpanded ? null : inst.id)}>
                          <div className="flex items-center gap-2 flex-1 min-w-0">
                            {isExpanded ? <ChevronDown size={14} className="text-aviva-secondary flex-shrink-0" /> : <ChevronRight size={14} className="text-aviva-secondary flex-shrink-0" />}
                            <span className="text-xs font-semibold text-aviva-text truncate">{inst.name}</span>
                          </div>
                          <div className="flex items-center gap-2 flex-shrink-0">
                            {tasks.length > 0 && <span className="text-[10px] text-aviva-secondary">{doneCount}/{tasks.length}</span>}
                            {inst.amount > 0 && <span className="text-[10px] text-aviva-gold font-medium">฿{inst.amount.toLocaleString()}</span>}
                            <span className={clsx("text-[10px] px-2 py-0.5 rounded-full", sc.color)}>{sc.label}</span>
                          </div>
                        </button>
                        {isExpanded && (
                          <div className="mt-3 space-y-3 border-t border-aviva-gold/10 pt-3">
                            {inst.created_by_name && (
                              <p className="text-[10px] text-aviva-gold bg-aviva-gold/10 px-2 py-1 rounded-lg inline-block">ส่งตรวจโดย {inst.created_by_name}</p>
                            )}
                            {inst.contractor_ack_name && (
                              <p className="text-[10px] text-green-400 bg-green-500/10 border border-green-500/20 px-2 py-1 rounded-lg inline-flex items-center gap-1">
                                ✍ ผู้รับเหมารับทราบ: <span className="font-semibold">{inst.contractor_ack_name}</span>
                                {inst.contractor_acknowledged_at && (
                                  <span className="text-green-400/60 ml-1">({new Date(inst.contractor_acknowledged_at).toLocaleDateString("th-TH", { day: "numeric", month: "short" })})</span>
                                )}
                              </p>
                            )}
                            {inst.paid_by && (
                              <p className="text-[10px] text-blue-400 bg-blue-500/10 border border-blue-500/20 px-2 py-1 rounded-lg inline-flex items-center gap-1">
                                💰 จ่ายโดย: <span className="font-semibold">{inst.paid_by}</span>
                                {inst.paid_at && (
                                  <span className="text-blue-400/60 ml-1">({new Date(inst.paid_at).toLocaleDateString("th-TH", { day: "numeric", month: "short" })})</span>
                                )}
                              </p>
                            )}
                            <div className="flex flex-wrap gap-1.5">
                              <button onClick={() => printQCChecklist(inst)} className="flex items-center gap-1 text-[11px] text-aviva-gold border border-aviva-gold/30 px-2 py-1.5 rounded-xl bg-aviva-gold/5 hover:bg-aviva-gold/10 transition-all">
                                <Printer size={11} /> Checklist QC
                              </button>
                              {inst.status === "paid" && (
                                <button onClick={() => printCertificate(inst)} className="flex items-center gap-1 text-[11px] text-green-400 border border-green-500/30 px-2 py-1.5 rounded-xl bg-green-500/5 hover:bg-green-500/10 transition-all">
                                  <Printer size={11} /> ใบรับรองผลงาน
                                </button>
                              )}
                            </div>
                            {inst.status === "rejected" && inst.rejection_reason && (
                              <div className="bg-red-500/10 border border-red-500/30 rounded-xl px-3 py-2">
                                <div className="flex items-center justify-between mb-0.5">
                                  <p className="text-[10px] text-red-400 font-semibold">เหตุผลที่ปฏิเสธ</p>
                                  <button onClick={() => printRejectionNotice(inst)} className="flex items-center gap-1 text-[10px] text-red-400/80 border border-red-500/20 px-1.5 py-0.5 rounded-lg hover:bg-red-500/10">
                                    <Printer size={9} /> แจ้งผู้รับเหมา
                                  </button>
                                </div>
                                <p className="text-xs text-red-300">{inst.rejection_reason}</p>
                                {inst.rejection_count && inst.rejection_count > 0 && (
                                  <p className="text-[10px] text-red-400/70 mt-0.5">ถูกปฏิเสธ {inst.rejection_count} ครั้ง</p>
                                )}
                              </div>
                            )}
                            {user?.isAdmin && (
                              <div className="space-y-2">
                                {(inst.status === "approved" || inst.status === "paid") && (
                                  <p className="text-[10px] text-aviva-secondary/70">🔒 ล็อกแล้ว — อนุมัติ/จ่ายงวดนี้ไปแล้ว แก้ยอดไม่ได้ (กันแก้หลังอนุมัติ)</p>
                                )}
                                <div className="flex items-center gap-2">
                                  <span className="text-[10px] text-aviva-secondary">มูลค่างวด (บาท)</span>
                                  <input key={`amt-${inst.id}-${inst.amount}`} type="number" defaultValue={inst.amount}
                                    disabled={inst.status === "approved" || inst.status === "paid"}
                                    onBlur={async e => {
                                      if (inst.status === "approved" || inst.status === "paid") return;
                                      const v = Number(e.target.value);
                                      if (!isNaN(v)) {
                                        await supabase.from("contractor_installments").update({ amount: v }).eq("id", inst.id);
                                        setInstallments(prev => prev.map(i => i.id === inst.id ? { ...i, amount: v } : i));
                                      }
                                    }}
                                    className="flex-1 bg-aviva-bg border border-aviva-gold/20 rounded-lg px-2 py-1 text-xs text-aviva-text outline-none disabled:opacity-50" />
                                </div>
                                <div className="grid grid-cols-2 gap-2">
                                  <div>
                                    <p className="text-[10px] text-aviva-secondary mb-0.5">ค่าแรง (บาท)</p>
                                    <input type="number" defaultValue={inst.labor_cost ?? 0}
                                      disabled={inst.status === "approved" || inst.status === "paid"}
                                      onBlur={async e => {
                                        if (inst.status === "approved" || inst.status === "paid") return;
                                        const v = Number(e.target.value);
                                        if (!isNaN(v)) {
                                          await supabase.from("contractor_installments").update({ labor_cost: v }).eq("id", inst.id);
                                          setInstallments(prev => prev.map(i => i.id === inst.id ? { ...i, labor_cost: v } : i));
                                        }
                                      }}
                                      className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-lg px-2 py-1 text-xs text-aviva-text outline-none disabled:opacity-50" />
                                  </div>
                                  <div>
                                    <p className="text-[10px] text-aviva-secondary mb-0.5">ค่าวัสดุ (บาท)</p>
                                    <input type="number" defaultValue={inst.material_cost ?? 0}
                                      disabled={inst.status === "approved" || inst.status === "paid"}
                                      onBlur={async e => {
                                        if (inst.status === "approved" || inst.status === "paid") return;
                                        const v = Number(e.target.value);
                                        if (!isNaN(v)) {
                                          await supabase.from("contractor_installments").update({ material_cost: v }).eq("id", inst.id);
                                          setInstallments(prev => prev.map(i => i.id === inst.id ? { ...i, material_cost: v } : i));
                                        }
                                      }}
                                      className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-lg px-2 py-1 text-xs text-aviva-text outline-none disabled:opacity-50" />
                                  </div>
                                </div>
                              </div>
                            )}
                            {/* 3.2: ยอดจ่ายสุทธิ (หัก ณ ที่จ่าย / ค่าปรับล่าช้า / เงินประกันผลงาน) — ฝ่ายบริหาร/การเงิน ตอนงวดอนุมัติ/จ่าย */}
                            {(inst.status === "approved" || inst.status === "paid") &&
                              (user?.isAdmin || user?.isManager || (user?.department ?? "").includes("การเงิน") || (user?.role ?? "").includes("finance")) &&
                              (() => {
                                const p = calcNetPayout(inst);
                                const locked = inst.status === "paid";
                                const save = async (patch: Partial<Installment>) => {
                                  const merged = { ...inst, ...patch };
                                  const net = calcNetPayout(merged).net;
                                  await supabase.from("contractor_installments").update({ ...patch, net_payout: net }).eq("id", inst.id);
                                  setInstallments(prev => prev.map(i => i.id === inst.id ? { ...i, ...patch, net_payout: net } : i));
                                  // Audit: บันทึกการแก้ค่าหัก ณ ที่จ่าย/เงินประกัน/ค่าปรับ หลังอนุมัติ (กันแก้เงียบ)
                                  const fld = Object.entries(patch).map(([k, v]) => `${k}=${v}`).join(", ");
                                  await logAction("construction", "installment_payout_edit",
                                    `แก้ยอดจ่ายงวด ${inst.name} (${inst.status}) — ${fld} → สุทธิ ${baht0(net)}`, inst.id);
                                };
                                const num = (s: string) => { const v = Number(s); return isNaN(v) ? 0 : v; };
                                const fld = "w-full bg-aviva-bg border border-aviva-gold/20 rounded-lg px-2 py-1 text-xs text-aviva-text outline-none disabled:opacity-50";
                                return (
                                  <div className="rounded-lg border border-aviva-gold/15 bg-aviva-bg/40 p-2.5 space-y-1.5">
                                    <p className="text-[10px] font-semibold text-aviva-gold">💸 ยอดจ่ายสุทธิผู้รับเหมา{locked ? " (จ่ายแล้ว — ล็อก)" : ""}</p>
                                    <div className="grid grid-cols-2 gap-2">
                                      <div><p className="text-[10px] text-aviva-secondary mb-0.5">หัก ณ ที่จ่าย (%)</p>
                                        <input type="number" defaultValue={inst.wht_rate ?? 3} disabled={locked} onBlur={e => save({ wht_rate: num(e.target.value) })} className={fld} /></div>
                                      <div><p className="text-[10px] text-aviva-secondary mb-0.5">เงินประกันผลงาน (%)</p>
                                        <input type="number" defaultValue={inst.retention_rate ?? 5} disabled={locked} onBlur={e => save({ retention_rate: num(e.target.value) })} className={fld} /></div>
                                      <div><p className="text-[10px] text-aviva-secondary mb-0.5">ค่าปรับ/วัน (บาท)</p>
                                        <input type="number" defaultValue={inst.penalty_per_day ?? 0} disabled={locked} onBlur={e => save({ penalty_per_day: num(e.target.value) })} className={fld} /></div>
                                      <div><p className="text-[10px] text-aviva-secondary mb-0.5">จำนวนวันล่าช้า</p>
                                        <input type="number" defaultValue={inst.days_late ?? 0} disabled={locked} onBlur={e => save({ days_late: Math.round(num(e.target.value)) })} className={fld} /></div>
                                    </div>
                                    <div className="text-[10px] space-y-0.5 pt-0.5">
                                      <div className="flex justify-between text-aviva-secondary"><span>ยอดงวด</span><span>{baht0(p.amount)}</span></div>
                                      <div className="flex justify-between text-red-300"><span>− หัก ณ ที่จ่าย {inst.wht_rate ?? 3}%</span><span>{baht0(p.wht)}</span></div>
                                      <div className="flex justify-between text-red-300"><span>− ค่าปรับล่าช้า {inst.days_late ?? 0} วัน</span><span>{baht0(p.penalty)}</span></div>
                                      <div className="flex justify-between text-red-300"><span>− เงินประกันผลงาน {inst.retention_rate ?? 5}%</span><span>{baht0(p.retention)}</span></div>
                                      <div className="flex justify-between font-bold text-green-400 border-t border-aviva-gold/10 pt-1 mt-0.5"><span>ยอดจ่ายสุทธิ</span><span>{baht0(p.net)}</span></div>
                                    </div>
                                  </div>
                                );
                              })()}
                            {((inst.labor_cost ?? 0) > 0 || (inst.material_cost ?? 0) > 0) && (
                              <p className="text-[10px] text-aviva-secondary/70">ค่าแรง ฿{(inst.labor_cost ?? 0).toLocaleString("th-TH")} · ค่าวัสดุ ฿{(inst.material_cost ?? 0).toLocaleString("th-TH")}</p>
                            )}
                            <button
                              onClick={() => {
                                const url = `${window.location.origin}/inspection?id=${inst.id}`;
                                navigator.clipboard.writeText(url);
                              }}
                              className="w-full py-1.5 text-[11px] text-aviva-secondary border border-aviva-gold/20 rounded-xl bg-aviva-bg/50 hover:border-aviva-gold/40 flex items-center justify-center gap-1.5"
                            >
                              <FileText size={11} /> สร้างลิงก์ตรวจสอบ
                            </button>
                            <InspectionPanel
                              inst={inst}
                              inspections={inspections.filter(i => i.contractor_installment_id === inst.id)}
                              instTemplates={instTemplates}
                              instWorkItems={instWorkItems}
                              uploadingInsp={uploadingInsp}
                              savingInsp={savingInsp}
                              onEnsure={() => ensureInspections(inst)}
                              onSave={saveInspectionResult}
                              onUpload={uploadInspectionPhoto}
                            />
                            <div>
                              <AttachDocButton entityType="contractor_installment" entityId={inst.id} attachedBy={user?.full_name ?? ""} templates={installmentDocTemplates(inst, selectedHouse?.house_number ?? "")} />
                            </div>
                            <div className="space-y-2 pt-1 border-t border-aviva-gold/10">
                              <p className="text-[10px] text-aviva-secondary/60 font-semibold uppercase tracking-wider pt-1">รายการงานย่อย</p>
                              {tasks.map(task => (
                                <div key={task.id} className="bg-aviva-bg/70 rounded-xl p-2.5 border border-aviva-gold/10 flex items-center gap-2">
                                  <button onClick={() => toggleTask(task)} className={clsx("w-5 h-5 rounded-md flex-shrink-0 border-2 flex items-center justify-center transition-all", task.is_complete ? "bg-green-500 border-green-500" : "border-aviva-gold/40")}>
                                    {task.is_complete && <Check size={10} className="text-white" />}
                                  </button>
                                  <span className={clsx("text-xs flex-1 text-left", task.is_complete ? "line-through text-aviva-secondary/50" : "text-aviva-text")}>{task.task_name}</span>
                                  <label className="cursor-pointer flex-shrink-0 relative">
                                    <input type="file" accept="image/*" capture="environment" multiple className="hidden" onChange={e => { const fs = Array.from(e.target.files ?? []); if (fs.length) uploadTaskPhoto(task, fs); e.target.value = ""; }} />
                                    {uploadingTask === task.id
                                      ? <Loader2 size={13} className="text-aviva-gold animate-spin" />
                                      : (task.photo_urls?.length ?? 0) > 0 || task.photo_url
                                        ? <><SignedImg src={task.photo_urls?.[0] ?? task.photo_url} alt="" imgClassName="w-7 h-7 rounded-lg object-cover border border-aviva-gold/20" />
                                            {(task.photo_urls?.length ?? 0) > 1 && <span className="absolute -top-1 -right-1 bg-aviva-gold text-aviva-bg text-[8px] font-bold rounded-full w-3.5 h-3.5 flex items-center justify-center">{task.photo_urls!.length}</span>}</>
                                        : <Camera size={13} className="text-aviva-secondary/40" />
                                    }
                                  </label>
                                  <button onClick={() => removeTask(task.id)} className="flex-shrink-0 text-aviva-secondary/30 hover:text-red-400 transition-colors">
                                    <Trash2 size={12} />
                                  </button>
                                </div>
                              ))}
                              <div className="flex gap-2">
                                <input
                                  type="text"
                                  placeholder="เพิ่มรายการงาน..."
                                  value={newTaskInputs[inst.id] ?? ""}
                                  onChange={e => setNewTaskInputs(prev => ({ ...prev, [inst.id]: e.target.value }))}
                                  onKeyDown={e => { if (e.key === "Enter") addTask(inst, newTaskInputs[inst.id] ?? ""); }}
                                  className="flex-1 bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2 text-xs text-aviva-text placeholder:text-aviva-secondary/40 outline-none focus:border-aviva-gold/50"
                                />
                                <button onClick={() => addTask(inst, newTaskInputs[inst.id] ?? "")} className="px-3 py-2 bg-aviva-gold/20 text-aviva-gold rounded-xl border border-aviva-gold/30 active:bg-aviva-gold/40">
                                  <Plus size={13} />
                                </button>
                              </div>
                            </div>
                            {inst.status !== "paid" && (
                              <div className="space-y-2 pt-1">
                                {inst.status === "in_review" && user?.isManager ? (
                                  <div className="flex gap-2">
                                    <button onClick={() => doAdvanceInst(inst)} className="flex-1 py-2 bg-green-500/20 text-green-400 border border-green-500/30 rounded-xl text-xs font-medium">✓ อนุมัติ</button>
                                    <button onClick={() => { const reason = window.prompt("ระบุเหตุผลที่ให้แก้ไข/ปฏิเสธ (จำเป็น):"); if (reason === null) return; if (!reason.trim()) { setToast({ msg: "ต้องระบุเหตุผลที่ให้แก้ไขก่อนตีกลับงวดงาน", type: "error" }); return; } rejectInstallment(inst, reason.trim()); }} className="flex-1 py-2 bg-red-500/20 text-red-400 border border-red-500/30 rounded-xl text-xs font-medium">✗ ปฏิเสธ</button>
                                  </div>
                                ) : inst.status === "in_review" && !user?.isManager ? (
                                  <div className="space-y-1.5">
                                    <div className="w-full py-2 bg-yellow-500/10 text-yellow-400 border border-yellow-500/30 rounded-xl text-xs text-center">
                                      รออนุมัติจากผู้จัดการ{inst.created_at ? ` · ${waitDaysFrom(inst.created_at)} วัน` : ""}
                                    </div>
                                    <button onClick={() => nudgeInst(inst)} disabled={nudgingInst === inst.id || nudgedInst.has(inst.id)}
                                      className="w-full flex items-center justify-center gap-1 py-2 bg-aviva-gold/15 text-aviva-gold border border-aviva-gold/25 rounded-xl text-xs font-semibold disabled:opacity-50">
                                      🔔 {nudgedInst.has(inst.id) ? "ทวงแล้ว" : nudgingInst === inst.id ? "กำลังส่ง…" : "ทวงถามอนุมัติ"}
                                    </button>
                                  </div>
                                ) : inst.status !== "in_review" ? (
                                  <button onClick={() => advanceInstStatus(inst)} disabled={inst.status === "approved"}
                                    className={clsx("w-full py-2 rounded-xl text-xs font-medium border", inst.status === "pending" || inst.status === "rejected" ? "bg-aviva-gold/20 text-aviva-gold border-aviva-gold/30" : "bg-blue-500/20 text-blue-400 border-blue-500/30")}>
                                    {inst.status === "pending" ? "ส่งตรวจสอบ" : inst.status === "rejected" ? "ส่งตรวจสอบอีกครั้ง" : "รออนุมัติจากระบบ"}
                                  </button>
                                ) : null}
                              </div>
                            )}
                            {inst.status !== "pending" && (
                              <div className="border-t border-aviva-gold/10 pt-2 mt-1">
                                <p className="text-[10px] font-semibold text-aviva-secondary/70 mb-1">ประวัติการส่งต่องาน</p>
                                <WorkflowTimeline sourceRecordId={inst.id} />
                              </div>
                            )}
                          </div>
                        )}
                      </GlassCard>
                    );
                  })
                )}
              </div>
            )}
          </>
        )}

        {part === "daily" && (
          <>
            <div className="flex gap-2">
              {(["reports", "defects"] as Tab[]).map(k => (
                <button key={k} onClick={() => setTab(k)} className={clsx("flex-1 py-2.5 rounded-xl text-xs font-medium border transition-all", tab === k ? "bg-aviva-gold text-aviva-bg border-aviva-gold" : "bg-aviva-card text-aviva-secondary border-aviva-gold/10")}>
                  {k === "reports" ? `รายงาน (${reports.length})` : openDefects ? `Defects (${openDefects})` : "Defects"}
                </button>
              ))}
            </div>

            {tab === "reports" && (
              <div className="space-y-3">
                <PeriodFilter period={rptPeriod} onChange={(p, s, e) => { setRptPeriod(p); setRptStart(s); setRptEnd(e); }} />
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <SectionHeader title="รายงานประจำวัน" subtitle="กรองตามช่วงเวลา" />
                  <div className="flex items-center gap-2">
                    <a href="/reports/my-reports" className="flex items-center gap-1.5 text-[11px] text-aviva-gold border border-aviva-gold/30 px-2 py-1.5 rounded-xl hover:border-aviva-gold/60 transition-all">
                      <FileText size={12} /> ดูรายงานของฉัน
                    </a>
                    {reports.length > 0 && (
                      <button onClick={printDailyReport} className="flex items-center gap-1.5 text-[11px] text-aviva-gold border border-aviva-gold/30 px-2 py-1.5 rounded-xl hover:border-aviva-gold/60 transition-all"><Printer size={12} /> พิมพ์รายงาน</button>
                    )}
                  </div>
                </div>
                {reports.length === 0 ? (
                  <GlassCard className="p-8 text-center"><ClipboardList size={28} className="text-aviva-secondary/30 mx-auto mb-2" /><p className="text-aviva-secondary text-sm">ยังไม่มีข้อมูล</p></GlassCard>
                ) : reports.map(r => {
                  const house = houses.find(h => h.id === r.house_id);
                  return (
                    <GlassCard key={r.id} className="p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-bold text-aviva-gold">{house ? houseLabel(house) : "—"}</span>
                            {r.work_type && <span className="text-[10px] bg-aviva-gold/10 text-aviva-gold/80 px-1.5 py-0.5 rounded-full">{r.work_type}</span>}
                            <span className="text-[10px] text-aviva-secondary">{new Date(r.created_at).toLocaleDateString("th-TH")} {new Date(r.created_at).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" })}</span>
                          </div>
                          <p className="text-sm text-aviva-text mt-0.5">{r.work_detail}</p>
                          {r.reported_by && <p className="text-[10px] text-aviva-secondary mt-0.5">โดย: {r.reported_by}</p>}
                          {r.issue && <p className="text-xs text-red-400 mt-0.5">⚠ {r.issue}</p>}
                          <div className="mt-3">
                            <PhotoGallery photos={r.photo_urls} captions={r.photo_captions} title="รูปตรวจงาน" />
                          </div>
                        </div>
                        <div className="flex items-center gap-2 flex-shrink-0">
                          <button onClick={e => openEditReport(r, e)} aria-label="แก้ไข" className="p-1.5 rounded-lg bg-aviva-bg border border-aviva-gold/10 hover:border-aviva-gold/40 transition-all"><Pencil size={12} className="text-aviva-secondary" /></button>
                          <div className="text-right"><p className="text-lg font-bold text-aviva-gold">{r.progress}%</p><p className="text-[10px] text-aviva-secondary">ความคืบหน้า</p></div>
                        </div>
                      </div>
                    </GlassCard>
                  );
                })}
                {!loading && reports.length >= rptLimit && (
                  <button onClick={() => { const next = rptLimit + 50; setRptLimit(next); fetchData(next); }} className="w-full py-2.5 text-xs text-aviva-secondary border border-aviva-gold/10 rounded-xl bg-aviva-card hover:border-aviva-gold/30 transition-all">โหลดเพิ่มเติม (แสดง {rptLimit} รายการแล้ว)</button>
                )}
              </div>
            )}

            {tab === "defects" && (
              <div className="space-y-3">
                <SectionHeader title="Defect Tracking" subtitle="ปัญหาที่ตรวจพบ" />
                {defects.length === 0 ? (
                  <GlassCard className="p-8 text-center"><Bug size={28} className="text-aviva-secondary/30 mx-auto mb-2" /><p className="text-aviva-secondary text-sm">ยังไม่มีรายการ Defect</p></GlassCard>
                ) : defects.map(d => {
                  const house = houses.find(h => h.id === d.house_id);
                  const ds = defectStatusConfig[d.status] ?? defectStatusConfig["Open"];
                  const severityMap: Record<string, { label: string; color: string }> = {
                    low: { label: "เล็กน้อย", color: "text-blue-400 bg-blue-400/10" },
                    medium: { label: "ปานกลาง", color: "text-yellow-400 bg-yellow-400/10" },
                    high: { label: "สูง", color: "text-orange-400 bg-orange-400/10" },
                    critical: { label: "วิกฤต", color: "text-red-400 bg-red-400/10" },
                  };
                  const sev = severityMap[d.severity ?? "medium"] ?? severityMap.medium;
                  const daysOpen = d.status !== "Resolved" ? Math.floor((Date.now() - new Date(d.reported_at).getTime()) / 86400000) : null;
                  const overdue = d.due_date && d.status !== "Resolved" && new Date(d.due_date) < new Date();
                  return (
                    <GlassCard key={d.defect_id} className={clsx("p-4", overdue && "border border-red-500/40")}>
                      <div className="flex items-start justify-between gap-2 mb-2">
                        <div className="flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-bold text-aviva-gold">{house ? houseLabel(house) : "—"}</span>
                            <span className="text-[10px] bg-orange-500/20 text-orange-400 px-1.5 py-0.5 rounded-full">{d.defect_category}</span>
                            <span className={clsx("text-[10px] px-1.5 py-0.5 rounded-full", sev.color)}>{sev.label}</span>
                            {daysOpen !== null && daysOpen > 7 && <span className="text-[10px] text-red-400 font-bold">⚠ {daysOpen} วัน</span>}
                          </div>
                          <p className="text-sm text-aviva-text mt-0.5">{d.description}</p>
                          <div className="flex items-center gap-3 mt-0.5">
                            <p className="text-[10px] text-aviva-secondary">{new Date(d.reported_at).toLocaleDateString("th-TH")}</p>
                            {d.assigned_to && <p className="text-[10px] text-aviva-secondary">ผู้รับผิดชอบ: {d.assigned_to}</p>}
                            {d.due_date && <p className={clsx("text-[10px]", overdue ? "text-red-400 font-bold" : "text-aviva-secondary")}>ครบกำหนด: {new Date(d.due_date).toLocaleDateString("th-TH")}</p>}
                          </div>
                        </div>
                        <span className={clsx("text-[10px] px-2 py-0.5 rounded-full flex-shrink-0", ds.color)}>{ds.label}</span>
                      </div>
                      {d.status !== "Resolved" && (
                        <div className="flex gap-2">
                          {d.status === "Open" && (
                            <button onClick={() => updateDefectStatus(d.defect_id, "In Progress")} className="flex-1 py-1.5 bg-yellow-500/20 text-yellow-400 border border-yellow-500/30 rounded-lg text-[10px] font-medium">เริ่มแก้ไข</button>
                          )}
                          <button onClick={() => updateDefectStatus(d.defect_id, "Resolved")} className="flex-1 py-1.5 bg-green-500/20 text-green-400 border border-green-500/30 rounded-lg text-[10px] font-medium">แก้ไขแล้ว</button>
                        </div>
                      )}
                    </GlassCard>
                  );
                })}
              </div>
            )}
          </>
        )}

        {part === "purchase" && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <SectionHeader title={`ใบขอสั่งซื้อ (${purchaseOrders.length})`} subtitle="ขออนุมัติจัดซื้อวัสดุ-อุปกรณ์" />
              <button onClick={() => setShowPRModal(true)}
                className="flex items-center gap-1.5 bg-aviva-gold text-aviva-bg text-xs font-bold px-3 py-2 rounded-xl">
                <Plus size={14} /> ขอสั่งซื้อ
              </button>
            </div>
            {purchaseOrders.length === 0 ? (
              <GlassCard className="p-8 text-center">
                <ShoppingCart size={28} className="text-aviva-secondary/30 mx-auto mb-2" />
                <p className="text-aviva-secondary text-sm">ยังไม่มีใบขอสั่งซื้อ</p>
                <p className="text-xs text-aviva-secondary/60 mt-1">กด &quot;ขอสั่งซื้อ&quot; เพื่อส่งขออนุมัติ</p>
              </GlassCard>
            ) : purchaseOrders.map(po => {
              const poStatusConfig: Record<string, { label: string; color: string }> = {
                pending:  { label: "รออนุมัติ",   color: "bg-yellow-500/20 text-yellow-400" },
                approved: { label: "อนุมัติแล้ว",  color: "bg-green-500/20 text-green-400" },
                rejected: { label: "ถูกปฏิเสธ",   color: "bg-red-500/20 text-red-400" },
                draft:    { label: "ร่าง",          color: "bg-gray-500/20 text-gray-400" },
              };
              const sc = poStatusConfig[po.status] ?? poStatusConfig.draft;
              const items = (po.items ?? []) as { name: string; qty: number; unit: string; unit_price: number }[];
              return (
                <GlassCard key={po.id} className="p-4 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-bold text-aviva-gold font-mono">{po.po_number ?? "—"}</span>
                        <span className={clsx("text-[10px] px-2 py-0.5 rounded-full font-medium", sc.color)}>{sc.label}</span>
                      </div>
                      <p className="text-sm text-aviva-text mt-0.5">จากบริษัท: {po.supplier_name}</p>
                      {po.requested_by && <p className="text-[10px] text-aviva-secondary mt-0.5">ขอโดย: {po.requested_by}</p>}
                      <p className="text-[10px] text-aviva-secondary/60">{new Date(po.created_at).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" })}</p>
                    </div>
                    {po.total_amount != null && po.total_amount > 0 && (
                      <p className="text-sm font-bold text-aviva-gold flex-shrink-0">฿{Number(po.total_amount).toLocaleString("th-TH")}</p>
                    )}
                  </div>
                  {items.length > 0 && (
                    <div className="bg-aviva-bg/50 rounded-xl p-2.5 space-y-1">
                      {items.map((it, i) => (
                        <div key={i} className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="text-aviva-text flex-1 truncate">{it.name}</span>
                          <span className="text-aviva-secondary">{it.qty} {it.unit}</span>
                          {it.unit_price > 0 && <span className="text-aviva-gold font-medium">฿{(it.qty * it.unit_price).toLocaleString("th-TH")}</span>}
                        </div>
                      ))}
                    </div>
                  )}
                  {po.notes && <p className="text-[10px] text-aviva-secondary/70 leading-relaxed">{po.notes}</p>}
                  {po.status === "approved" && po.approved_by && (
                    <p className="text-[10px] text-green-400">✓ อนุมัติโดย {po.approved_by}</p>
                  )}
                  <div className="pt-1 border-t border-aviva-gold/10">
                    <AttachDocButton entityType="purchase_order" entityId={po.id} attachedBy={user?.full_name ?? ""} templates={poTemplates(po)} />
                  </div>
                </GlassCard>
              );
            })}
          </div>
        )}
      </div>

      {showSummaryModal && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm" role="presentation">
          <div className="w-full max-w-lg bg-aviva-card rounded-t-3xl p-6 pb-10 space-y-4 max-h-[90vh] overflow-y-auto mb-14" role="dialog" aria-modal="true" aria-labelledby="summary-modal-title">
            <div className="flex items-center justify-between">
              <div>
                <h2 id="summary-modal-title" className="text-lg font-bold text-aviva-text">สรุปรายงานประจำวัน</h2>
                <p className="text-[11px] text-aviva-secondary mt-0.5">รวบรวมงานทั้งวัน — แก้ไขได้ก่อนส่ง/พิมพ์</p>
              </div>
              <button onClick={() => setShowSummaryModal(false)} aria-label="ปิด"><X size={20} className="text-aviva-secondary" /></button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="summaryform-date" className="text-xs text-aviva-secondary mb-1 block">วันที่รายงาน</label>
                <input id="summaryform-date" type="date" value={summaryForm.date} onChange={e => setSummaryForm(p => ({ ...p, date: e.target.value }))}
                  className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
              </div>
              <div>
                <label htmlFor="summaryform-reporter" className="text-xs text-aviva-secondary mb-1 block">ผู้จัดทำรายงาน</label>
                <input id="summaryform-reporter" type="text" value={summaryForm.reporter} onChange={e => setSummaryForm(p => ({ ...p, reporter: e.target.value }))}
                  placeholder="ชื่อวิศวกร / หัวหน้าทีม"
                  className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
              </div>
            </div>
            <div className="bg-aviva-gold/5 border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-xs text-aviva-secondary flex gap-4">
              <span className="text-aviva-gold font-semibold">ภาพรวมวันนี้</span>
              <span>ยูนิต: <strong className="text-aviva-text">{houses.length}</strong></span>
              <span>คืบหน้า: <strong className="text-aviva-gold">{overallProgress}%</strong></span>
              <span>Defect: <strong className={defects.filter(d => d.status === "Open").length > 0 ? "text-red-400" : "text-green-400"}>{defects.filter(d => d.status === "Open").length}</strong></span>
            </div>
            <div>
              <label htmlFor="summaryform-contractor_summary" className="text-[10px] font-semibold text-aviva-secondary/70 mb-1 block uppercase tracking-wider">งานตรวจผู้รับเหมา</label>
              <textarea id="summaryform-contractor_summary" value={summaryForm.contractor_summary}
                onChange={e => setSummaryForm(p => ({ ...p, contractor_summary: e.target.value }))}
                rows={4}
                className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-xs text-aviva-text outline-none focus:border-aviva-gold/50 resize-none leading-relaxed" />
            </div>
            <div>
              <label htmlFor="summaryform-daily_summary" className="text-[10px] font-semibold text-aviva-secondary/70 mb-1 block uppercase tracking-wider">งานรายวัน</label>
              <textarea id="summaryform-daily_summary" value={summaryForm.daily_summary}
                onChange={e => setSummaryForm(p => ({ ...p, daily_summary: e.target.value }))}
                rows={4}
                className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-xs text-aviva-text outline-none focus:border-aviva-gold/50 resize-none leading-relaxed" />
            </div>
            <div>
              <label htmlFor="summaryform-problems" className="text-[10px] font-semibold text-aviva-secondary/70 mb-1 block uppercase tracking-wider">ปัญหา / ข้อสังเกตพิเศษ</label>
              <textarea id="summaryform-problems" value={summaryForm.problems}
                onChange={e => setSummaryForm(p => ({ ...p, problems: e.target.value }))}
                rows={3}
                placeholder="ระบุปัญหาเพิ่มเติม หรือข้อสังเกตสำหรับผู้บริหาร..."
                className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-2.5 text-xs text-aviva-text placeholder:text-aviva-secondary/40 outline-none focus:border-aviva-gold/50 resize-none leading-relaxed" />
            </div>
            <div>
              <label className="text-[10px] font-semibold text-aviva-secondary/70 mb-1 block uppercase tracking-wider">แนบรูปภาพเพิ่มเติม (เลือกได้หลายรูป)</label>
              <MultiPhotoInput value={summaryPhotos} onChange={setSummaryPhotos} />
            </div>
            <div className="flex gap-3 pt-1">
              <button onClick={printSummaryReport}
                className="flex-1 py-3 flex items-center justify-center gap-2 border border-aviva-gold/30 text-aviva-gold rounded-xl text-sm font-medium hover:bg-aviva-gold/5 transition-all">
                <Printer size={14} /> พิมพ์รายงาน
              </button>
              <button onClick={submitSummaryReport}
                disabled={sendingSummary || uploadingSummaryPhoto}
                className="flex-1 py-3 bg-aviva-gold text-aviva-bg font-bold rounded-xl text-sm flex items-center justify-center gap-2 disabled:opacity-50">
                {sendingSummary || uploadingSummaryPhoto ? <><Loader2 size={14} className="animate-spin" /> กำลังส่ง...</> : <><Send size={14} /> ส่งรายงาน</>}
              </button>
            </div>
          </div>
        </div>
      )}

      {showDefectModal && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm" role="presentation">
          <div className="w-full max-w-lg bg-aviva-card rounded-t-3xl p-6 pb-10 space-y-4 mb-14" role="dialog" aria-modal="true" aria-labelledby="defect-modal-title">
            <div className="flex items-center justify-between">
              <h2 id="defect-modal-title" className="text-lg font-bold text-aviva-text">บันทึก Defect{defectHouse ? ` — ${defectHouse.house_number}` : ""}</h2>
              <button onClick={() => { setShowDefectModal(false); setDefectHouse(null); }} aria-label="ปิด"><X size={20} className="text-aviva-secondary" /></button>
            </div>
            <div className="space-y-3">
              {!defectHouse && (
                <div>
                  <label htmlFor="defectform-house_id" className="text-xs text-aviva-secondary mb-1 block">เลือกยูนิต *</label>
                  <select id="defectform-house_id" value={defectForm.house_id} onChange={e => setDefectForm({ ...defectForm, house_id: e.target.value })} className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text outline-none focus:border-aviva-gold/60">
                    <option value="">-- เลือกยูนิต --</option>
                    {houses.map(h => <option key={h.id} value={h.id}>{houseLabel(h)}</option>)}
                  </select>
                </div>
              )}
              <div>
                <label htmlFor="defectform-defect_category" className="text-xs text-aviva-secondary mb-1 block">ประเภทปัญหา</label>
                <select id="defectform-defect_category" value={defectForm.defect_category} onChange={e => setDefectForm({ ...defectForm, defect_category: e.target.value })} className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text outline-none focus:border-aviva-gold/60">
                  {DEFECT_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="defectform-description" className="text-xs text-aviva-secondary mb-1 block">รายละเอียด *</label>
                <textarea id="defectform-description" value={defectForm.description} onChange={e => setDefectForm({ ...defectForm, description: e.target.value })} placeholder="อธิบายปัญหาที่พบ..." rows={3} className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text placeholder:text-aviva-secondary/40 outline-none focus:border-aviva-gold/60 resize-none" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="defectform-severity" className="text-xs text-aviva-secondary mb-1 block">ความรุนแรง</label>
                  <select id="defectform-severity" value={defectForm.severity} onChange={e => setDefectForm({ ...defectForm, severity: e.target.value })} className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text outline-none focus:border-aviva-gold/60">
                    <option value="low">เล็กน้อย</option><option value="medium">ปานกลาง</option><option value="high">สูง</option><option value="critical">วิกฤต</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="defectform-due_date" className="text-xs text-aviva-secondary mb-1 block">กำหนดแก้ไขภายใน</label>
                  <input id="defectform-due_date" type="date" value={defectForm.due_date} onChange={e => setDefectForm({ ...defectForm, due_date: e.target.value })} className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text outline-none focus:border-aviva-gold/60" />
                </div>
              </div>
              <div>
                <label htmlFor="defectform-installment_no" className="text-xs text-aviva-secondary mb-1 block">งวดงานที่เกี่ยวข้อง</label>
                <select id="defectform-installment_no" value={defectForm.installment_no} onChange={e => setDefectForm({ ...defectForm, installment_no: e.target.value })} className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text outline-none focus:border-aviva-gold/60">
                  <option value="">— ไม่ระบุ —</option>
                  {INSTALLMENT_NAMES.map((n, i) => <option key={i + 1} value={String(i + 1)}>{n}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="defectform-assigned_to" className="text-xs text-aviva-secondary mb-1 block">มอบหมายให้</label>
                <input id="defectform-assigned_to" type="text" value={defectForm.assigned_to} onChange={e => setDefectForm({ ...defectForm, assigned_to: e.target.value })} placeholder="ชื่อผู้รับผิดชอบหรือผู้รับเหมา" className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text placeholder:text-aviva-secondary/40 outline-none focus:border-aviva-gold/60" />
              </div>
            </div>
            <button onClick={handleSaveDefect} disabled={saving || !defectForm.description || (!defectHouse && !defectForm.house_id)} className="w-full bg-aviva-gold text-aviva-bg font-bold py-3.5 rounded-2xl text-sm disabled:opacity-50">{saving ? "กำลังบันทึก..." : "บันทึก Defect"}</button>
          </div>
        </div>
      )}

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm" role="presentation">
          <div className="w-full max-w-lg bg-aviva-card rounded-t-3xl p-6 pb-10 space-y-4 max-h-[85vh] overflow-y-auto mb-14" role="dialog" aria-modal="true" aria-labelledby="report-modal-title">
            <div className="flex items-center justify-between">
              <h2 id="report-modal-title" className="text-lg font-bold text-aviva-text">{editingReport ? "แก้ไขรายงาน" : selectedHouse ? `บันทึกรายงาน — ${selectedHouse.house_number}` : "บันทึกรายงานประจำวัน"}</h2>
              <button onClick={() => { setShowModal(false); setEditingReport(null); }} aria-label="ปิด"><X size={20} className="text-aviva-secondary" /></button>
            </div>
            <div className="space-y-3">
              {!selectedHouse && !editingReport && (
                <div>
                  <label htmlFor="dailyform-house_id" className="text-xs text-aviva-secondary mb-1 block">เลือกยูนิต *</label>
                  <select id="dailyform-house_id" value={form.house_id} onChange={e => setForm({ ...form, house_id: e.target.value })} className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text outline-none focus:border-aviva-gold/60">
                    <option value="">-- เลือกยูนิต --</option>
                    {houses.map(h => <option key={h.id} value={h.id}>{houseLabel(h)} ({h.progress}%)</option>)}
                  </select>
                </div>
              )}
              <div>
                <label htmlFor="dailyform-work_type" className="text-xs text-aviva-secondary mb-1 block">ประเภทงาน</label>
                <select id="dailyform-work_type" value={form.work_type} onChange={e => setForm({ ...form, work_type: e.target.value })} className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text outline-none focus:border-aviva-gold/60">
                  {WORK_TYPES.map(wt => <option key={wt} value={wt}>{wt}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="dailyform-work_detail" className="text-xs text-aviva-secondary mb-1 block">งานที่ทำวันนี้ *</label>
                <textarea id="dailyform-work_detail" value={form.work_detail} onChange={e => setForm({ ...form, work_detail: e.target.value })} placeholder="อธิบายงานที่ดำเนินการ..." rows={3} className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text placeholder:text-aviva-secondary/40 outline-none focus:border-aviva-gold/60 resize-none" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="dailyform-progress" className="text-xs text-aviva-secondary mb-1 block">ความคืบหน้า</label>
                  <select id="dailyform-progress" value={form.progress} onChange={e => setForm({ ...form, progress: e.target.value })} className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text outline-none focus:border-aviva-gold/60">
                    <option value="">-- เลือก --</option>
                    {[10,20,30,40,50,60,70,80,90,100].map(p => <option key={p} value={String(p)}>{p}%</option>)}
                  </select>
                </div>
                {!editingReport && (
                  <div>
                    <label htmlFor="dailyform-new_status" className="text-xs text-aviva-secondary mb-1 block">สถานะก่อสร้าง</label>
                    <select id="dailyform-new_status" value={form.new_status} onChange={e => setForm({ ...form, new_status: e.target.value as ConstructionStatus })} className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text outline-none focus:border-aviva-gold/60">
                      {CONSTRUCTION_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  </div>
                )}
              </div>
              <div>
                <label htmlFor="dailyform-reported_by" className="text-xs text-aviva-secondary mb-1 block">ผู้จัดทำรายงาน</label>
                <input id="dailyform-reported_by" type="text" value={form.reported_by} onChange={e => setForm({ ...form, reported_by: e.target.value })} list="reporter-list" placeholder="ชื่อวิศวกร / ช่างควบคุมงาน" className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text placeholder:text-aviva-secondary/40 outline-none focus:border-aviva-gold/60" />
                <datalist id="reporter-list">{reporterNames.map(name => <option key={name} value={name} />)}</datalist>
              </div>
              <div>
                <label htmlFor="dailyform-issue" className="text-xs text-aviva-secondary mb-1 block">ปัญหา / ข้อสังเกต</label>
                <input id="dailyform-issue" type="text" value={form.issue} onChange={e => setForm({ ...form, issue: e.target.value })} placeholder="ถ้าไม่มีปัญหาให้เว้นว่าง" className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text placeholder:text-aviva-secondary/40 outline-none focus:border-aviva-gold/60" />
              </div>
              <div>
                <label className="text-xs text-aviva-secondary mb-1 block">แนบรูปภาพการตรวจงาน (เลือกได้หลายรูป)</label>
                <MultiPhotoInput
                  value={dailyPhotos}
                  onChange={setDailyPhotos}
                  existingUrls={dailyExistingUrls}
                  onRemoveExisting={(_u, i) => {
                    setDailyExistingUrls(prev => prev.filter((_, idx) => idx !== i));
                    setDailyExistingCaptions(prev => prev.filter((_, idx) => idx !== i));
                  }}
                  captions={dailyCaptions}
                  onCaptionsChange={setDailyCaptions}
                  existingCaptions={dailyExistingCaptions}
                  onExistingCaptionsChange={setDailyExistingCaptions}
                  captionPlaceholder="รูปนี้คือจุดไหน เช่น เทพื้นชั้น 1 ฝั่งหน้าบ้าน"
                />
              </div>
            </div>
            <button onClick={handleSave} disabled={saving || uploadingDailyPhoto || !form.work_detail || (!selectedHouse && !editingReport && !form.house_id)} className="w-full bg-aviva-gold text-aviva-bg font-bold py-3.5 rounded-2xl text-sm disabled:opacity-50">{saving || uploadingDailyPhoto ? "กำลังบันทึก..." : editingReport ? "บันทึกการแก้ไข" : "บันทึกรายงาน"}</button>
          </div>
        </div>
      )}

      {showHouseEditModal && editingHouse && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm" role="presentation">
          <div className="w-full max-w-lg bg-aviva-card rounded-t-3xl p-6 pb-10 space-y-4 max-h-[85vh] overflow-y-auto mb-14" role="dialog" aria-modal="true" aria-labelledby="house-edit-modal-title">
            <div className="flex items-center justify-between">
              <h2 id="house-edit-modal-title" className="text-lg font-bold text-aviva-text">แก้ไขยูนิต — {editingHouse.house_number}</h2>
              <button onClick={() => { setShowHouseEditModal(false); setEditingHouse(null); }} aria-label="ปิด"><X size={20} className="text-aviva-secondary" /></button>
            </div>
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="houseeditform-house_number" className="text-xs text-aviva-secondary mb-1 block">หมายเลขยูนิต</label>
                  <input id="houseeditform-house_number" type="text" value={houseForm.house_number} onChange={e => setHouseForm({ ...houseForm, house_number: e.target.value })} className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text outline-none focus:border-aviva-gold/60" />
                </div>
                <div>
                  <label htmlFor="houseeditform-status" className="text-xs text-aviva-secondary mb-1 block">สถานะก่อสร้าง</label>
                  <select id="houseeditform-status" value={houseForm.status} onChange={e => setHouseForm({ ...houseForm, status: e.target.value as ConstructionStatus })} className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text outline-none focus:border-aviva-gold/60">
                    {CONSTRUCTION_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </div>
              </div>
              <div>
                <label htmlFor="houseeditform-contractor" className="text-xs text-aviva-secondary mb-1 block">ผู้รับเหมา</label>
                <input id="houseeditform-contractor" type="text" value={houseForm.contractor} onChange={e => setHouseForm({ ...houseForm, contractor: e.target.value })} className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text outline-none focus:border-aviva-gold/60" />
              </div>
              <div>
                <label htmlFor="houseeditform-phase" className="text-xs text-aviva-secondary mb-1 block">เฟส / ขั้นตอน</label>
                <input id="houseeditform-phase" type="text" value={houseForm.phase} onChange={e => setHouseForm({ ...houseForm, phase: e.target.value })} placeholder="เช่น งานโครงสร้าง" className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text placeholder:text-aviva-secondary/40 outline-none focus:border-aviva-gold/60" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="houseeditform-progress" className="text-xs text-aviva-secondary mb-1 block">ความคืบหน้า (%)</label>
                  <input id="houseeditform-progress" type="number" min="0" max="100" value={houseForm.progress} onChange={e => setHouseForm({ ...houseForm, progress: e.target.value })} className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text outline-none focus:border-aviva-gold/60" />
                </div>
                <div>
                  <label htmlFor="houseeditform-delayed_days" className="text-xs text-aviva-secondary mb-1 block">ล่าช้า (วัน){editingHouse && computedDelayDays(editingHouse) > 0 && <span className="text-red-400"> · ล่าช้า {computedDelayDays(editingHouse)} วัน (คำนวณจากกำหนดเสร็จ)</span>}</label>
                  <input id="houseeditform-delayed_days" type="number" min="0" value={houseForm.delayed_days} onChange={e => setHouseForm({ ...houseForm, delayed_days: e.target.value })} className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text outline-none focus:border-aviva-gold/60" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="houseeditform-planned_completion_date" className="text-xs text-aviva-secondary mb-1 block">กำหนดเสร็จ</label>
                  <input id="houseeditform-planned_completion_date" type="date" value={houseForm.planned_completion_date} onChange={e => setHouseForm({ ...houseForm, planned_completion_date: e.target.value })} className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text outline-none focus:border-aviva-gold/60" />
                </div>
                <div>
                  <label htmlFor="houseeditform-site_engineer" className="text-xs text-aviva-secondary mb-1 block">วิศวกร/ช่างควบคุม</label>
                  <input id="houseeditform-site_engineer" type="text" value={houseForm.site_engineer} onChange={e => setHouseForm({ ...houseForm, site_engineer: e.target.value })} placeholder="ชื่อวิศวกรประจำยูนิต" className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text placeholder:text-aviva-secondary/40 outline-none focus:border-aviva-gold/60" />
                </div>
              </div>
              {/* ข้อมูลสัญญาผู้รับเหมา — แสดงในใบส่งงวดงาน */}
              <div>
                <label htmlFor="houseeditform-contract_no" className="text-xs text-aviva-secondary mb-1 block">เลขที่สัญญาผู้รับเหมา</label>
                <input id="houseeditform-contract_no" type="text" value={houseForm.contract_no} onChange={e => setHouseForm({ ...houseForm, contract_no: e.target.value })} placeholder="เช่น 0669/1" className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text placeholder:text-aviva-secondary/40 outline-none focus:border-aviva-gold/60" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="houseeditform-contract_start" className="text-xs text-aviva-secondary mb-1 block">วันเริ่มสัญญา</label>
                  <input id="houseeditform-contract_start" type="date" value={houseForm.contract_start_date} onChange={e => setHouseForm({ ...houseForm, contract_start_date: e.target.value })} className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text outline-none focus:border-aviva-gold/60" />
                </div>
                <div>
                  <label htmlFor="houseeditform-contract_end" className="text-xs text-aviva-secondary mb-1 block">วันสิ้นสุดสัญญา</label>
                  <input id="houseeditform-contract_end" type="date" value={houseForm.contract_end_date} onChange={e => setHouseForm({ ...houseForm, contract_end_date: e.target.value })} className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text outline-none focus:border-aviva-gold/60" />
                </div>
              </div>
            </div>
            <button onClick={handleSaveHouse} disabled={saving} className="w-full bg-aviva-gold text-aviva-bg font-bold py-3.5 rounded-2xl text-sm disabled:opacity-50">{saving ? "กำลังบันทึก..." : "บันทึกการแก้ไข"}</button>
          </div>
        </div>
      )}

      {showAckModal && ackInst && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm" role="presentation">
          <div className="w-full max-w-lg bg-aviva-card rounded-t-3xl p-6 pb-10 space-y-4 mb-14" role="dialog" aria-modal="true" aria-labelledby="ack-modal-title">
            <div className="flex items-center justify-between">
              <div>
                <h2 id="ack-modal-title" className="text-base font-bold text-aviva-text">ผู้รับเหมาลงชื่อรับทราบ</h2>
                <p className="text-xs text-aviva-secondary mt-0.5">{ackInst.name} — {instHouse?.house_number}</p>
              </div>
              <button onClick={() => { setShowAckModal(false); setAckInst(null); setAckName(""); }} aria-label="ปิด"><X size={20} className="text-aviva-secondary" /></button>
            </div>
            <div className="bg-aviva-gold/5 border border-aviva-gold/20 rounded-xl p-3 space-y-1 text-[11px] text-aviva-secondary">
              <p className="font-semibold text-aviva-gold mb-1">ผลการตรวจงาน</p>
              {(() => {
                const instInsps = inspections.filter(i => i.contractor_installment_id === ackInst.id);
                const pass = instInsps.filter(i => i.result === "pass" || i.result === "acceptable").length;
                const total = instInsps.length;
                return total > 0
                  ? <p>ผ่าน <span className="text-green-400 font-bold">{pass}</span> / {total} รายการ {pass === total ? "✓ ครบทุกรายการ" : ""}</p>
                  : <p className="text-aviva-secondary/60">ยังไม่มีรายการตรวจ</p>;
              })()}
              <p>มูลค่างวด: <span className="text-aviva-gold font-semibold">฿{ackInst.amount.toLocaleString("th-TH")}</span></p>
            </div>
            <div>
              <label htmlFor="consform-ack_name" className="text-xs text-aviva-secondary mb-1.5 block font-medium">ชื่อผู้รับเหมา (ลงชื่อรับทราบผลการตรวจ) *</label>
              <input
                id="consform-ack_name"
                type="text"
                value={ackName}
                onChange={e => setAckName(e.target.value)}
                placeholder="กรอกชื่อ-นามสกุลผู้รับเหมา"
                className="w-full bg-aviva-bg border border-aviva-gold/30 rounded-xl px-4 py-3 text-sm text-aviva-text placeholder:text-aviva-secondary/40 outline-none focus:border-aviva-gold/70"
              />
              <p className="text-[10px] text-aviva-secondary/60 mt-1">การกรอกชื่อและกด &quot;ยืนยันและส่งตรวจสอบ&quot; ถือเป็นการลงชื่อรับทราบผลการตรวจงานของผู้รับเหมา</p>
            </div>
            <div className="flex gap-3 pt-1">
              <button onClick={() => { setShowAckModal(false); setAckInst(null); setAckName(""); }} className="flex-1 py-3 rounded-xl border border-aviva-gold/20 text-aviva-secondary text-sm">ยกเลิก</button>
              <button onClick={handleAckAndSubmit} disabled={!ackName.trim()} className="flex-1 py-3 rounded-xl bg-aviva-gold text-aviva-bg font-bold text-sm disabled:opacity-40">ยืนยันและส่งตรวจสอบ</button>
            </div>
          </div>
        </div>
      )}

      {confirmInst && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm px-4" role="presentation">
          <div className="w-full max-w-sm bg-aviva-card rounded-2xl p-6 space-y-4" role="alertdialog" aria-labelledby="confirm-modal-title">
            <h2 id="confirm-modal-title" className="text-base font-bold text-aviva-text">ยืนยันการส่งเบิก?</h2>
            <p className="text-sm text-aviva-secondary">{confirmInst.name} — เปลี่ยนสถานะเป็น &quot;{instStatusConfig[({ pending: "in_review", in_review: "approved" } as Record<string,string>)[confirmInst.status] ?? confirmInst.status]?.label}&quot;</p>
            <div className="flex gap-3">
              <button onClick={() => setConfirmInst(null)} className="flex-1 py-3 rounded-xl border border-aviva-gold/20 text-aviva-secondary text-sm">ยกเลิก</button>
              <button onClick={() => doAdvanceInst(confirmInst)} className="flex-1 py-3 rounded-xl bg-aviva-gold text-aviva-bg font-bold text-sm">ยืนยัน</button>
            </div>
          </div>
        </div>
      )}

      {showPRModal && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm" role="presentation">
          <div className="w-full max-w-lg bg-aviva-card rounded-t-3xl p-6 pb-10 space-y-4 max-h-[90vh] overflow-y-auto mb-14" role="dialog" aria-modal="true" aria-labelledby="pr-modal-title">
            <div className="flex items-center justify-between">
              <div>
                <h2 id="pr-modal-title" className="text-lg font-bold text-aviva-text">ใบขอสั่งซื้อ</h2>
                <p className="text-[11px] text-aviva-secondary mt-0.5">Purchase Request — ฝ่ายก่อสร้าง</p>
              </div>
              <button onClick={() => setShowPRModal(false)} aria-label="ปิด"><X size={20} className="text-aviva-secondary" /></button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="consform-house" className="text-xs text-aviva-secondary mb-1 block">บ้าน / หน้างาน</label>
                <select id="consform-house" value={prForm.house_id} onChange={e => setPrForm(p => ({ ...p, house_id: e.target.value }))}
                  className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-3 text-sm text-aviva-text outline-none focus:border-aviva-gold/60">
                  <option value="">— เลือกหน้างาน —</option>
                  {houses.map(h => <option key={h.id} value={h.id}>{h.house_number}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="consform-category" className="text-xs text-aviva-secondary mb-1 block">หมวดวัสดุ</label>
                <select id="consform-category" value={prForm.category} onChange={e => setPrForm(p => ({ ...p, category: e.target.value }))}
                  className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-3 py-3 text-sm text-aviva-text outline-none focus:border-aviva-gold/60">
                  {MATERIAL_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="consform-supplier_name" className="text-xs text-aviva-secondary mb-1 block">ผู้จัดจำหน่าย / บริษัทที่สั่งซื้อ *</label>
              <input id="consform-supplier_name" type="text" value={prForm.supplier_name} onChange={e => setPrForm(p => ({ ...p, supplier_name: e.target.value }))}
                placeholder="ชื่อร้านค้า / บริษัท"
                className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text placeholder:text-aviva-secondary/40 outline-none focus:border-aviva-gold/60" />
            </div>
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="text-xs text-aviva-secondary font-medium">รายการสั่งซื้อ *</label>
                <button onClick={() => setPrItems(p => [...p, { name: "", qty: "1", unit: "ชิ้น", unit_price: "0" }])}
                  className="flex items-center gap-1 text-[11px] text-aviva-gold border border-aviva-gold/30 px-2 py-1 rounded-lg bg-aviva-gold/5 hover:bg-aviva-gold/10 transition-all">
                  <Plus size={11} /> เพิ่มรายการ
                </button>
              </div>
              <div className="space-y-2">
                {prItems.map((it, i) => (
                  <div key={i} className="bg-aviva-bg/60 rounded-xl p-3 space-y-2">
                    <div className="flex gap-2">
                      <input type="text" placeholder="ชื่อวัสดุ/อุปกรณ์ *" value={it.name}
                        onChange={e => setPrItems(p => p.map((x, j) => j === i ? { ...x, name: e.target.value } : x))}
                        className="flex-1 bg-aviva-bg border border-aviva-gold/20 rounded-lg px-3 py-2 text-sm text-aviva-text placeholder:text-aviva-secondary/40 outline-none focus:border-aviva-gold/50" />
                      {prItems.length > 1 && (
                        <button onClick={() => setPrItems(p => p.filter((_, j) => j !== i))} className="text-red-400/60 hover:text-red-400 p-1 transition-colors">
                          <X size={14} />
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <p className="text-[9px] text-aviva-secondary mb-1">จำนวน</p>
                        <input type="number" min="1" value={it.qty}
                          onChange={e => setPrItems(p => p.map((x, j) => j === i ? { ...x, qty: e.target.value } : x))}
                          className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-lg px-2 py-2 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
                      </div>
                      <div>
                        <p className="text-[9px] text-aviva-secondary mb-1">หน่วย</p>
                        <input type="text" value={it.unit}
                          onChange={e => setPrItems(p => p.map((x, j) => j === i ? { ...x, unit: e.target.value } : x))}
                          className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-lg px-2 py-2 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
                      </div>
                      <div>
                        <p className="text-[9px] text-aviva-secondary mb-1">ราคา/หน่วย</p>
                        <input type="number" min="0" value={it.unit_price}
                          onChange={e => setPrItems(p => p.map((x, j) => j === i ? { ...x, unit_price: e.target.value } : x))}
                          className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-lg px-2 py-2 text-sm text-aviva-text outline-none focus:border-aviva-gold/50" />
                      </div>
                    </div>
                    {Number(it.qty) > 0 && Number(it.unit_price) > 0 && (
                      <p className="text-[11px] text-aviva-gold text-right">รวม: ฿{(Number(it.qty) * Number(it.unit_price)).toLocaleString("th-TH")}</p>
                    )}
                  </div>
                ))}
              </div>
              {prItems.some(it => it.name.trim() && Number(it.unit_price) > 0) && (
                <div className="flex justify-between items-center mt-2 px-1">
                  <span className="text-xs text-aviva-secondary">มูลค่ารวมทั้งสิ้น</span>
                  <span className="text-sm font-bold text-aviva-gold">
                    ฿{prItems.filter(it => it.name.trim()).reduce((s, it) => s + (Number(it.qty) || 0) * (Number(it.unit_price) || 0), 0).toLocaleString("th-TH")}
                  </span>
                </div>
              )}
            </div>
            <div>
              <label htmlFor="consform-notes" className="text-xs text-aviva-secondary mb-1 block">หมายเหตุ / เหตุผลที่ต้องการสั่งซื้อ</label>
              <textarea id="consform-notes" value={prForm.notes} onChange={e => setPrForm(p => ({ ...p, notes: e.target.value }))}
                placeholder="อธิบายความจำเป็นและการใช้งาน..."
                rows={3}
                className="w-full bg-aviva-bg border border-aviva-gold/20 rounded-xl px-4 py-3 text-sm text-aviva-text placeholder:text-aviva-secondary/40 outline-none focus:border-aviva-gold/60 resize-none" />
            </div>
            <div>
              <label className="text-xs text-aviva-secondary mb-1 block">แนบใบเสนอราคา / เอกสารร้านค้า (รูปหรือ PDF)</label>
              <MultiPhotoInput value={prFiles} onChange={setPrFiles} accept="image/*,application/pdf" label="แตะเพื่อแนบใบเสนอราคา/เอกสาร" />
            </div>
            <div className="bg-aviva-gold/5 border border-aviva-gold/20 rounded-xl p-3 text-[11px] text-aviva-secondary space-y-0.5">
              <p>ผู้ขอ: <span className="text-aviva-text font-medium">{user?.full_name ?? user?.email ?? "—"}</span></p>
              <p>หลังส่งคำขอ ผู้จัดการจะได้รับแจ้งเตือนเพื่ออนุมัติในหน้า &quot;ระบบอนุมัติ&quot; · ผลอนุมัติจะแจ้งกลับถึงคุณ</p>
            </div>
            <button onClick={handleSubmitPR}
              disabled={savingPR || !prForm.supplier_name || !prItems.some(it => it.name.trim())}
              className="w-full bg-aviva-gold text-aviva-bg font-bold py-3.5 rounded-2xl text-sm flex items-center justify-center gap-2 disabled:opacity-50">
              {savingPR ? <><Loader2 size={14} className="animate-spin" /> กำลังส่ง...</> : <><ShoppingCart size={14} /> ส่งขออนุมัติ</>}
            </button>
          </div>
        </div>
      )}

      {toast && <Toast message={toast.msg} type={toast.type} onClose={() => setToast(null)} />}
    </div>
  );
}
"use client";
// ลบรูปรายงานของแปลงที่โอนแล้ว (ออกจากแอป) — Pom อนุมัติ 19 ธ.ค. 2569 เมื่อสำรองครบแล้ว
// ⚠️ ลบถาวร กู้คืนไม่ได้ · รายชื่อแปลงที่ลบได้ถูกจำกัดฝั่ง server (ALLOWED_PLOTS) ตามผลสำรองที่ ONE ตรวจแล้ว
import { useState } from "react";
import Link from "next/link";
import { ChevronLeft, Trash2, AlertTriangle } from "lucide-react";
import GlassCard from "@/components/GlassCard";
import { supabase } from "@/lib/supabase";
import { useCurrentUser } from "@/lib/user-context";

const API = "/api/admin/remove-plot-photos";
type Row = { plot: string; transferred: boolean; photos: number; deletable: number };

export default function RemovePlotPhotosPage() {
  const user = useCurrentUser();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState("");
  const [confirmed, setConfirmed] = useState<Record<string, boolean>>({});

  async function token() {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? "";
  }

  async function scan() {
    setMsg("กำลังตรวจรายการ...");
    const res = await fetch(API, { headers: { Authorization: `Bearer ${await token()}` } });
    const j = await res.json();
    if (!res.ok) { setMsg(`ตรวจไม่สำเร็จ: ${j.error}`); return; }
    setRows(j.plots); setMsg("");
  }

  async function remove(r: Row) {
    if (!confirm(`ลบรูปแปลง ${r.plot} จำนวน ${r.photos} รูปออกจากแอปถาวร?\nต้องมีไฟล์สำรองใน OneDrive แล้วเท่านั้น`)) return;
    setBusy(r.plot); setMsg("");
    const res = await fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await token()}` },
      body: JSON.stringify({ plot: r.plot, expectedCount: r.photos }),
    });
    const j = await res.json();
    setBusy("");
    if (!res.ok) { setMsg(`ลบไม่สำเร็จ: ${j.error}`); return; }
    setMsg(`แปลง ${j.plot}: ลบแล้ว ${j.removed} รูป · ไม่สำเร็จ ${j.failed} รูป`);
    scan();
  }

  if (!user?.isAdmin) return <div className="p-6 text-aviva-secondary">หน้านี้สำหรับผู้บริหาร (CEO/COO/admin) เท่านั้น</div>;

  return (
    <div className="min-h-screen bg-aviva-bg pb-24">
      <div className="sticky top-0 z-40 bg-aviva-bg/95 backdrop-blur-sm border-b border-aviva-gold/10 px-4 pt-12 pb-4">
        <div className="max-w-lg mx-auto flex items-center gap-3">
          <Link href="/settings" className="p-2 rounded-xl bg-aviva-card border border-aviva-gold/10"><ChevronLeft size={18} className="text-aviva-secondary" /></Link>
          <div className="flex items-center gap-2"><Trash2 size={18} className="text-rose-400" /><h1 className="text-lg font-bold text-aviva-text">ลบรูปแปลงที่โอนแล้ว</h1></div>
        </div>
      </div>
      <div className="px-4 py-6 max-w-lg mx-auto space-y-4">
        <GlassCard className="p-4 space-y-2">
          <p className="text-sm text-aviva-text">ลบรูปรายงานของแปลงที่โอนแล้วออกจากแอป (ไฟล์จริง + รายการอ้างอิง) เพื่อลดพื้นที่เก็บไฟล์</p>
          <p className="text-xs text-amber-400 flex gap-1"><AlertTriangle size={14} className="shrink-0" />ลบถาวร กู้คืนไม่ได้ — ใช้ได้เฉพาะแปลงที่ตรวจแล้วว่าสำรองครบใน OneDrive และมีข้อมูลโอนในระบบ</p>
        </GlassCard>
        {!rows && <button onClick={scan} className="w-full py-3 rounded-xl bg-aviva-gold text-black font-semibold">ตรวจรายการ</button>}
        {rows?.map(r => (
          <GlassCard key={r.plot} className="p-4 space-y-3">
            <p className="text-sm text-aviva-text">แปลง {r.plot} · {r.photos} รูป · {r.transferred ? "โอนแล้ว ✓" : "ยังไม่พบข้อมูลโอน"}</p>
            {r.photos === 0 && <p className="text-xs text-aviva-secondary">ไม่มีรูปเหลือให้ลบ</p>}
            {r.photos > 0 && r.transferred && (
              <>
                <label className="flex items-start gap-2 text-xs text-aviva-secondary">
                  <input type="checkbox" checked={!!confirmed[r.plot]} onChange={e => setConfirmed(c => ({ ...c, [r.plot]: e.target.checked }))} />
                  ยืนยันว่ามีไฟล์สำรองแปลง {r.plot} ใน OneDrive ครบแล้ว และเข้าใจว่าลบแล้วกู้คืนไม่ได้
                </label>
                <button disabled={!confirmed[r.plot] || busy === r.plot} onClick={() => remove(r)}
                  className="w-full py-3 rounded-xl bg-rose-500 text-white font-semibold disabled:opacity-40">
                  {busy === r.plot ? "กำลังลบ..." : `ลบรูปแปลง ${r.plot}`}
                </button>
              </>
            )}
          </GlassCard>
        ))}
        {msg && <p className="text-sm text-aviva-secondary">{msg}</p>}
      </div>
    </div>
  );
}

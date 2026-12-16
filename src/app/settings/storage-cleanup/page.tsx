"use client";
// ย่อรูปรายงานงานเก่า (เก่ากว่า 3 เดือน) เพื่อลดพื้นที่ Supabase — Pom อนุมัติ 16 ธ.ค. 2569
// เบราว์เซอร์ดาวน์โหลดรูป → ย่อด้วย compressImage → ส่งให้ API เขียนทับไฟล์เดิม
import { useState } from "react";
import Link from "next/link";
import { ChevronLeft, ImageDown, AlertTriangle } from "lucide-react";
import GlassCard from "@/components/GlassCard";
import { supabase } from "@/lib/supabase";
import { useCurrentUser } from "@/lib/user-context";
import { compressImage } from "@/lib/image-compress";

const BUCKET = "document-attachments";
const API = "/api/admin/recompress-photos";
const mb = (b: number) => (b / 1048576).toFixed(1);

type Item = { name: string; size: number };

export default function StorageCleanupPage() {
  const user = useCurrentUser();
  const [items, setItems] = useState<Item[] | null>(null);
  const [total, setTotal] = useState(0);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(0);
  const [saved, setSaved] = useState(0);
  const [failed, setFailed] = useState(0);
  const [msg, setMsg] = useState("");
  const [confirmed, setConfirmed] = useState(false);

  async function token() {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? "";
  }

  async function scan() {
    setMsg("กำลังตรวจรายการ...");
    const res = await fetch(API, { headers: { Authorization: `Bearer ${await token()}` } });
    const j = await res.json();
    if (!res.ok) { setMsg(`ตรวจไม่สำเร็จ: ${j.error}`); return; }
    setItems(j.files); setTotal(j.totalBytes); setMsg("");
  }

  async function one(it: Item, tk: string) {
    const { data: signed, error } = await supabase.storage.from(BUCKET).createSignedUrl(it.name, 600);
    if (error || !signed) throw new Error("signed url");
    const blob = await (await fetch(signed.signedUrl)).blob();
    const small = await compressImage(new File([blob], it.name, { type: blob.type || "image/jpeg" }));
    if (small.type !== "image/jpeg" || small.size >= it.size * 0.9) return 0;
    const fd = new FormData();
    fd.append("name", it.name);
    fd.append("file", small);
    const res = await fetch(API, { method: "POST", headers: { Authorization: `Bearer ${tk}` }, body: fd });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error);
    return j.ok ? j.before - j.after : 0;
  }

  async function run() {
    if (!items) return;
    setRunning(true); setDone(0); setSaved(0); setFailed(0);
    let tk = await token();
    const queue = [...items];
    const worker = async () => {
      while (queue.length) {
        const it = queue.shift()!;
        try { const s = await one(it, tk); setSaved(v => v + s); }
        catch { setFailed(v => v + 1); tk = await token(); }
        setDone(v => v + 1);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    setRunning(false);
  }

  if (!user?.isAdmin) {
    return <div className="p-6 text-aviva-secondary">หน้านี้สำหรับผู้บริหาร (CEO/COO/admin) เท่านั้น</div>;
  }

  return (
    <div className="min-h-screen bg-aviva-bg pb-24">
      <div className="sticky top-0 z-40 bg-aviva-bg/95 backdrop-blur-sm border-b border-aviva-gold/10 px-4 pt-12 pb-4">
        <div className="max-w-lg mx-auto flex items-center gap-3">
          <Link href="/settings" className="p-2 rounded-xl bg-aviva-card border border-aviva-gold/10"><ChevronLeft size={18} className="text-aviva-secondary" /></Link>
          <div className="flex items-center gap-2"><ImageDown size={18} className="text-aviva-gold" /><h1 className="text-lg font-bold text-aviva-text">ย่อรูปรายงานเก่า</h1></div>
        </div>
      </div>
      <div className="px-4 py-6 max-w-lg mx-auto space-y-4">
        <GlassCard className="p-4 space-y-2">
          <p className="text-sm text-aviva-text">ย่อรูปรายงานงานที่เก่ากว่า 3 เดือนและใหญ่กว่า 250KB ให้เหลือด้านยาวสุด 1280px เพื่อลดพื้นที่เก็บไฟล์</p>
          <p className="text-xs text-aviva-secondary flex gap-1"><AlertTriangle size={14} className="text-amber-400 shrink-0" />รูปเดิมจะถูกเขียนทับ ย้อนกลับไม่ได้ ลิงก์ในรายงานยังใช้ได้เหมือนเดิม</p>
        </GlassCard>
        {!items && <button onClick={scan} className="w-full py-3 rounded-xl bg-aviva-gold text-black font-semibold">ตรวจรายการรูปที่เข้าเกณฑ์</button>}
        {items && (
          <GlassCard className="p-4 space-y-3">
            <p className="text-sm text-aviva-text">เข้าเกณฑ์ {items.length} รูป รวม {mb(total)} MB</p>
            {(running || done > 0) && (
              <p className="text-sm text-aviva-secondary">ทำแล้ว {done}/{items.length} · ประหยัดได้ {mb(saved)} MB · ไม่สำเร็จ {failed}</p>
            )}
            {!running && done === 0 && items.length > 0 && (
              <>
                <label className="flex items-start gap-2 text-xs text-aviva-secondary">
                  <input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
                  เข้าใจแล้วว่ารูปเดิมจะถูกเขียนทับและย้อนกลับไม่ได้
                </label>
                <button disabled={!confirmed} onClick={run} className="w-full py-3 rounded-xl bg-aviva-gold text-black font-semibold disabled:opacity-40">เริ่มย่อรูป</button>
              </>
            )}
          </GlassCard>
        )}
        {msg && <p className="text-sm text-aviva-secondary">{msg}</p>}
      </div>
    </div>
  );
}

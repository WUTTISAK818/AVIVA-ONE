"use client";
// ย้ายรูปรายงานที่เก่ากว่า 3 เดือนออกจากแอป (ต้นฉบับอยู่ใน OneDrive) — Pom สั่ง 19 ธ.ค. 2569
// 20 ธ.ค. 69: ต้องเลือกไฟล์ รายการรูปทั้งหมด.csv จาก OneDrive ให้หน้าเว็บเทียบทุกรูปก่อน ปุ่มย้ายถึงกดได้
// กลุ่มที่ทำได้ถูกจำกัดฝั่ง server (ALLOWED_GROUPS) ตามผลตรวจไฟล์สำรอง · เรียกคืนได้ที่หน้า "เรียกคืนรูปแปลงจาก OneDrive"
import { useState, type ChangeEvent } from "react";
import Link from "next/link";
import { ChevronLeft, Archive, AlertTriangle } from "lucide-react";
import GlassCard from "@/components/GlassCard";
import { supabase } from "@/lib/supabase";
import { useCurrentUser } from "@/lib/user-context";

const API = "/api/admin/remove-old-photos";
type Row = { group: string; photos: number; files: { path: string; size: number }[] };
const BUCKET_PREFIX = "document-attachments/";

// อ่าน CSV ที่หน้าสำรองเขียน (ทุกช่องอยู่ใน "" · "" = " ภายใน)
function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ""; let q = false;
  const t = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (c !== "\r") cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

export default function RemoveOldPhotosPage() {
  const user = useCurrentUser();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState("");
  const [confirmed, setConfirmed] = useState<Record<string, boolean>>({});
  // รายการไฟล์ที่สำรองแล้ว (path ใน storage → ขนาด) จาก รายการรูปทั้งหมด.csv
  const [backup, setBackup] = useState<Map<string, number> | null>(null);

  async function pickBackupList(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    const all = parseCsv(await f.text());
    const head = all[0] ?? [];
    const iPath = head.indexOf("storage_path"); const iSize = head.indexOf("size_bytes");
    if (iPath < 0 || iSize < 0) { setMsg("ไฟล์นี้ไม่ใช่รายการรูปจากหน้าสำรอง (ไม่มีคอลัมน์ storage_path / size_bytes)"); return; }
    const m = new Map<string, number>();
    for (const r of all.slice(1)) {
      const p = r[iPath] ?? ""; const sz = Number(r[iSize]);
      if (p.startsWith(BUCKET_PREFIX) && sz > 0) m.set(p.slice(BUCKET_PREFIX.length), sz);
    }
    setBackup(m); setMsg(`อ่านรายการสำรองแล้ว ${m.size.toLocaleString()} รูป`);
  }
  // รูปของกลุ่มที่ยังไม่อยู่ในรายการสำรอง หรือขนาดไม่ตรง
  const notBacked = (r: Row) => backup ? r.files.filter(f => backup.get(f.path) !== f.size).length : r.photos;

  async function token() {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? "";
  }
  async function scan() {
    setMsg("กำลังตรวจรายการ...");
    const res = await fetch(API, { headers: { Authorization: `Bearer ${await token()}` } });
    const j = await res.json();
    if (!res.ok) { setMsg(`ตรวจไม่สำเร็จ: ${j.error}`); return; }
    setRows(j.groups); setMsg("");
  }
  async function remove(r: Row) {
    setBusy(r.group); setMsg("");
    const res = await fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await token()}` },
      body: JSON.stringify({ group: r.group, expectedCount: r.photos, verified: r.files.filter(f => backup?.get(f.path) === f.size).map(f => f.path) }),
    });
    const j = await res.json();
    setBusy("");
    if (!res.ok) { setMsg(`ไม่สำเร็จ: ${j.error}`); return; }
    setMsg(`${j.group}: ย้ายออกแล้ว ${j.removed} รูป · ไม่สำเร็จ ${j.failed}${j.remaining ? ` · เหลือ ${j.remaining} รูป กดอีกครั้ง` : ""}`);
    setConfirmed(c => ({ ...c, [r.group]: false }));
    scan();
  }

  if (!user?.isAdmin) return <div className="p-6 text-aviva-secondary">หน้านี้สำหรับผู้บริหาร (CEO/COO/admin) เท่านั้น</div>;

  return (
    <div className="min-h-screen bg-aviva-bg pb-24">
      <div className="sticky top-0 z-40 bg-aviva-bg/95 backdrop-blur-sm border-b border-aviva-gold/10 px-4 pt-12 pb-4">
        <div className="max-w-lg mx-auto flex items-center gap-3">
          <Link href="/settings" className="p-2 rounded-xl bg-aviva-card border border-aviva-gold/10"><ChevronLeft size={18} className="text-aviva-secondary" /></Link>
          <div className="flex items-center gap-2"><Archive size={18} className="text-amber-400" /><h1 className="text-lg font-bold text-aviva-text">ย้ายรูปเก่าเกิน 3 เดือนไป OneDrive</h1></div>
        </div>
      </div>
      <div className="px-4 py-6 max-w-lg mx-auto space-y-4">
        <GlassCard className="p-4 space-y-2">
          <p className="text-sm text-aviva-text">ลบรูปรายงานที่อัปโหลดเกิน 3 เดือนออกจากแอป ต้นฉบับอยู่ใน OneDrive โฟลเดอร์ AVIVA ONE รูปรายแปลง</p>
          <p className="text-xs text-amber-400 flex gap-1"><AlertTriangle size={14} className="shrink-0" />รูปจะหายจากรายงานในแอป ต้องการดูให้ใช้หน้า &quot;เรียกคืนรูปแปลงจาก OneDrive&quot;</p>
        </GlassCard>
        <GlassCard className="p-4 space-y-2">
          <p className="text-sm text-aviva-text">ขั้นที่ 1: เลือกไฟล์ รายการรูปทั้งหมด.csv จากโฟลเดอร์สำรองใน OneDrive เพื่อเทียบว่าทุกรูปสำรองแล้ว</p>
          <input type="file" accept=".csv" aria-label="เลือกรายการรูปที่สำรองแล้ว" onChange={pickBackupList} className="block w-full text-xs text-aviva-secondary" />
        </GlassCard>
        {!rows && <button onClick={scan} className="w-full py-3 rounded-xl bg-aviva-gold text-black font-semibold">ตรวจรายการ</button>}
        {rows?.map(r => (
          <GlassCard key={r.group} className="p-4 space-y-3">
            <p className="text-sm text-aviva-text">{r.group} · รูปเก่ากว่า 3 เดือน {r.photos} รูป</p>
            {r.photos === 0 && <p className="text-xs text-aviva-secondary">ไม่มีรูปเหลือให้ย้าย</p>}
            {r.photos > 0 && (
              <>
                <p className={`text-xs ${backup && notBacked(r) === 0 ? "text-green-400" : "text-amber-400"}`}>
                  {!backup ? "ยังไม่ได้เลือกรายการสำรอง — ย้ายไม่ได้" : notBacked(r) === 0 ? `สำรองครบทุกรูป ${r.photos}/${r.photos}` : `ยังไม่ได้สำรอง ${notBacked(r)} รูป — ย้ายไม่ได้ ต้องสำรองก่อน`}
                </p>
                <label className="flex items-start gap-2 text-xs text-aviva-secondary">
                  <input type="checkbox" checked={!!confirmed[r.group]} onChange={e => setConfirmed(c => ({ ...c, [r.group]: e.target.checked }))} />
                  ยืนยันว่ามีไฟล์สำรองของ {r.group} ใน OneDrive ครบแล้ว
                </label>
                <button disabled={!confirmed[r.group] || busy === r.group || !backup || notBacked(r) > 0} onClick={() => remove(r)}
                  className="w-full py-3 rounded-xl bg-amber-500 text-black font-semibold disabled:opacity-40">
                  {busy === r.group ? "กำลังย้าย..." : `ย้ายรูป ${r.group} ออกจากแอป`}
                </button>
              </>
            )}
          </GlassCard>
        ))}
        {msg && <p className="text-sm text-aviva-text">{msg}</p>}
      </div>
    </div>
  );
}

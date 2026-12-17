"use client";
// สำรองรูปรายงานงานต้นฉบับลงโฟลเดอร์ในเครื่อง (เช่นโฟลเดอร์ OneDrive) แยกรายแปลง — Pom สั่ง 17 ธ.ค. 2569
// กฎ Pom: ห้ามย่อ/เขียนทับรูปจนกว่าจะมีสำรองที่กู้คืนได้ → หน้านี้ต้องรันก่อนหน้า "ย่อรูปรายงานเก่า"
// ใช้ File System Access API (Chrome/Edge บนคอมพิวเตอร์) — ไม่เขียนอะไรลง Supabase เลย (อ่านอย่างเดียว)
import { useState } from "react";
import Link from "next/link";
import { ChevronLeft, HardDriveDownload, CheckCircle2 } from "lucide-react";
import GlassCard from "@/components/GlassCard";
import { supabase } from "@/lib/supabase";
import { useCurrentUser } from "@/lib/user-context";

type Row = { id: string; file_url: string | null; caption: string | null; uploaded_at: string | null; work_reports: { report_date: string | null } | null };
type Item = { id: string; bucket: string; path: string; plot: string; date: string; caption: string; fileName: string };

const NO_CODE = "ไม่มีรหัส";
const TOP_NAME = "AVIVA ONE รูปรายแปลง";

// รหัสแปลงจากต้นคำบรรยาย เช่น "V28-ทาสี..." / "A 9 ..." → V28 / A09
function plotCode(caption: string | null): string | null {
  const m = (caption ?? "").match(/^\s*([A-Za-zก-ฮ]{1,3})\s?-?\s?(\d{1,3})/);
  if (!m) return null;
  return m[1].toUpperCase() + m[2].padStart(2, "0");
}

function parseUrl(u: string | null): { bucket: string; path: string } | null {
  const m = (u ?? "").match(/\/storage\/v1\/object\/(?:public\/|sign\/)?([^/?]+)\/(.+?)(?:\?|$)/);
  return m ? { bucket: m[1], path: decodeURIComponent(m[2]) } : null;
}

const csvCell = (s: string) => `"${s.replace(/"/g, '""')}"`;
const mb = (b: number) => (b / 1048576).toFixed(1);

export default function PhotoBackupPage() {
  const user = useCurrentUser();
  const [items, setItems] = useState<Item[] | null>(null);
  const [byPlot, setByPlot] = useState<[string, number][]>([]);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(0);
  const [skipped, setSkipped] = useState(0);
  const [bytes, setBytes] = useState(0);
  const [failed, setFailed] = useState<string[]>([]);
  const [finished, setFinished] = useState(false);
  const [msg, setMsg] = useState("");

  async function scan() {
    setMsg("กำลังโหลดรายการรูป...");
    const all: Row[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase.from("work_report_attachments")
        .select("id,file_url,caption,uploaded_at,work_reports(report_date)")
        .order("uploaded_at", { ascending: true }).range(from, from + 999);
      if (error) { setMsg(`โหลดไม่สำเร็จ: ${error.message}`); return; }
      all.push(...((data ?? []) as unknown as Row[]));
      if (!data || data.length < 1000) break;
    }
    const list: Item[] = [];
    for (const r of all) {
      const loc = parseUrl(r.file_url);
      if (!loc) continue;
      const base = loc.path.split("/").pop() ?? r.id;
      const date = (r.work_reports?.report_date ?? r.uploaded_at ?? "").slice(0, 10) || "ไม่ทราบวันที่";
      const plot = plotCode(r.caption) ?? NO_CODE;
      list.push({ id: r.id, ...loc, plot, date, caption: r.caption ?? "", fileName: `${date}_${base}` });
    }
    // รูป rpt-* ที่อยู่ใน storage แต่ไม่ได้ผูกกับรายงาน (หน้าย่อรูปจะแตะด้วย) → สำรองเข้า "ไม่มีรหัส"
    const known = new Set(list.filter(i => i.bucket === "document-attachments").map(i => i.path));
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await supabase.storage.from("document-attachments").list("", { limit: 1000, offset, sortBy: { column: "name", order: "asc" } });
      if (error) { setMsg(`โหลดรายการไฟล์ไม่สำเร็จ: ${error.message}`); return; }
      for (const o of data ?? []) {
        if (!o.name.startsWith("rpt-") || known.has(o.name)) continue;
        const date = (o.created_at ?? "").slice(0, 10) || "ไม่ทราบวันที่";
        list.push({ id: `orphan:${o.name}`, bucket: "document-attachments", path: o.name, plot: NO_CODE, date, caption: "(ไม่ได้ผูกกับรายงาน)", fileName: `${date}_${o.name}` });
      }
      if (!data || data.length < 1000) break;
    }
    const counts = new Map<string, number>();
    list.forEach(i => counts.set(i.plot, (counts.get(i.plot) ?? 0) + 1));
    setByPlot([...counts.entries()].sort((a, b) => b[1] - a[1]));
    setItems(list); setMsg("");
  }

  async function run() {
    if (!items) return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    if (!w.showDirectoryPicker) { setMsg("เบราว์เซอร์นี้เลือกโฟลเดอร์ไม่ได้ — ใช้ Chrome หรือ Edge บนคอมพิวเตอร์"); return; }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let root: any;
    try { root = await w.showDirectoryPicker({ mode: "readwrite" }); } catch { return; }
    // ถ้าเลือกโฟลเดอร์ "AVIVA ONE รูปรายแปลง" (ที่สร้างไว้ใน OneDrive) ใช้เลย ไม่ซ้อนโฟลเดอร์
    const top = root.name === TOP_NAME ? root : await root.getDirectoryHandle(TOP_NAME, { create: true });
    setRunning(true); setDone(0); setSkipped(0); setBytes(0); setFailed([]); setFinished(false);

    const dirs = new Map<string, unknown>();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const dirOf = async (plot: string, date?: string): Promise<any> => {
      const key = plot === NO_CODE && date ? `${NO_CODE}/${date}` : plot;
      if (!dirs.has(key)) {
        const base = await top.getDirectoryHandle(plot, { create: true });
        dirs.set(key, plot === NO_CODE && date ? await base.getDirectoryHandle(date, { create: true }) : base);
      }
      return dirs.get(key);
    };
    const fails: string[] = [];
    const sizes = new Map<string, number>();

    const one = async (it: Item) => {
      const dir = await dirOf(it.plot, it.date);
      // ข้ามไฟล์ที่สำรองไว้แล้ว (รันซ้ำได้ ต่อจากที่ค้าง)
      try {
        const existing = await (await dir.getFileHandle(it.fileName)).getFile();
        if (existing.size > 0) { sizes.set(it.id, existing.size); setSkipped(v => v + 1); return; }
      } catch { /* ยังไม่มีไฟล์ */ }
      const { data, error } = await supabase.storage.from(it.bucket).download(it.path);
      if (error || !data) throw new Error(error?.message ?? "download failed");
      const fh = await dir.getFileHandle(it.fileName, { create: true });
      const ws = await fh.createWritable();
      await ws.write(data); await ws.close();
      const check = await fh.getFile(); // อ่านกลับมาตรวจขนาดให้ตรงต้นฉบับ
      if (check.size !== data.size) throw new Error("ขนาดไม่ตรง");
      sizes.set(it.id, check.size);
      setBytes(v => v + check.size);
    };

    const queue = [...items];
    const worker = async () => {
      while (queue.length) {
        const it = queue.shift()!;
        try { await one(it); } catch (e) { fails.push(`${it.plot}/${it.fileName}: ${e instanceof Error ? e.message : e}`); }
        setDone(v => v + 1);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);

    // รายการรายแปลง + รายการรวม (เปิดด้วย Excel ได้)
    const header = "plot,report_date,file_name,size_bytes,caption,storage_path\n";
    const line = (i: Item) => [i.plot, i.date, i.fileName, String(sizes.get(i.id) ?? ""), i.caption, `${i.bucket}/${i.path}`].map(csvCell).join(",");
    const writeText = async (dir: { getFileHandle: (n: string, o: object) => Promise<{ createWritable: () => Promise<{ write: (d: Blob) => Promise<void>; close: () => Promise<void> }> }> }, name: string, text: string) => {
      const ws = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await ws.write(new Blob(["\uFEFF" + text], { type: "text/csv" })); await ws.close();
    };
    for (const plot of new Set(items.map(i => i.plot))) {
      await writeText(await dirOf(plot), "รายการรูป.csv", header + items.filter(i => i.plot === plot).map(line).join("\n"));
    }
    await writeText(top, "รายการรูปทั้งหมด.csv", header + items.map(line).join("\n"));
    const summary = `แปลง,จำนวนรูปในแอป,สำรองแล้ว\n` + byPlot.map(([p, n]) =>
      [p, String(n), String(items.filter(i => i.plot === p && sizes.has(i.id)).length)].map(csvCell).join(",")).join("\n")
      + `\n${csvCell("รวม")},${items.length},${sizes.size}\n` + (fails.length ? `\nไม่สำเร็จ\n${fails.map(csvCell).join("\n")}\n` : "");
    await writeText(top, "สรุปการสำรอง.csv", summary);

    setFailed(fails); setRunning(false); setFinished(true);
  }

  if (!user?.isAdmin) return <div className="p-6 text-aviva-secondary">หน้านี้สำหรับผู้บริหาร (CEO/COO/admin) เท่านั้น</div>;

  const total = items?.length ?? 0;
  return (
    <div className="min-h-screen bg-aviva-bg pb-24">
      <div className="sticky top-0 z-40 bg-aviva-bg/95 backdrop-blur-sm border-b border-aviva-gold/10 px-4 pt-12 pb-4">
        <div className="max-w-lg mx-auto flex items-center gap-3">
          <Link href="/settings" className="p-2 rounded-xl bg-aviva-card border border-aviva-gold/10"><ChevronLeft size={18} className="text-aviva-secondary" /></Link>
          <div className="flex items-center gap-2"><HardDriveDownload size={18} className="text-aviva-gold" /><h1 className="text-lg font-bold text-aviva-text">สำรองรูปรายงาน (รายแปลง)</h1></div>
        </div>
      </div>
      <div className="px-4 py-6 max-w-lg mx-auto space-y-4">
        <GlassCard className="p-4 space-y-2">
          <p className="text-sm text-aviva-text">บันทึกรูปรายงานงานต้นฉบับทุกรูปลงโฟลเดอร์ในคอมพิวเตอร์ แยกโฟลเดอร์ตามรหัสแปลงในคำบรรยายรูป พร้อมไฟล์รายการรูปของแต่ละแปลง</p>
          <p className="text-xs text-aviva-secondary">ใช้ Chrome หรือ Edge บนคอมพิวเตอร์ แล้วเลือกโฟลเดอร์ OneDrive "AVIVA ONE รูปรายแปลง" (อยู่ใน AVIVA PRIVATE APP) เพื่อให้ซิงก์ขึ้นคลาวด์ · หน้านี้อ่านอย่างเดียว ไม่แก้รูปในแอป · ถ้าหยุดกลางทาง กดใหม่ได้ ระบบข้ามรูปที่สำรองแล้ว</p>
        </GlassCard>
        {!items && <button onClick={scan} className="w-full py-3 rounded-xl bg-aviva-gold text-black font-semibold">ตรวจรายการรูป</button>}
        {items && (
          <GlassCard className="p-4 space-y-3">
            <p className="text-sm text-aviva-text">รูปทั้งหมด {total} รูป · {byPlot.length} โฟลเดอร์</p>
            <div className="text-xs text-aviva-secondary grid grid-cols-3 gap-1">
              {byPlot.map(([p, n]) => <span key={p}>{p}: {n}</span>)}
            </div>
            {(running || finished) && (
              <p className="text-sm text-aviva-secondary">ทำแล้ว {done}/{total} · ดาวน์โหลดใหม่ {mb(bytes)} MB · มีอยู่แล้ว {skipped} · ไม่สำเร็จ {failed.length}</p>
            )}
            {!running && !finished && <button onClick={run} className="w-full py-3 rounded-xl bg-aviva-gold text-black font-semibold">เลือกโฟลเดอร์และเริ่มสำรอง</button>}
            {finished && failed.length === 0 && (
              <p className="text-sm text-green-400 flex items-center gap-1"><CheckCircle2 size={16} />สำรองครบทุกรูป ดูสรุปได้ที่ไฟล์ "สรุปการสำรอง.csv"</p>
            )}
            {finished && failed.length > 0 && (
              <div className="space-y-2">
                <p className="text-sm text-amber-400">ไม่สำเร็จ {failed.length} รูป — กดสำรองอีกครั้งเพื่อเก็บส่วนที่ขาด</p>
                <button onClick={run} className="w-full py-2 rounded-xl border border-aviva-gold/30 text-aviva-gold text-sm">สำรองอีกครั้ง</button>
              </div>
            )}
          </GlassCard>
        )}
        {msg && <p className="text-sm text-aviva-secondary">{msg}</p>}
      </div>
    </div>
  );
}

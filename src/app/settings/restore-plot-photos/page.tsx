"use client";
// เรียกคืนรูปรายงานรายแปลงจากไฟล์สำรองใน OneDrive — Pom สั่ง 19 ธ.ค. 2569 ("ย้ายไป OneDrive แล้วมีปุ่มเรียกคืน")
// อ่านไฟล์จากโฟลเดอร์ "AVIVA ONE รูปรายแปลง" (ที่หน้า "สำรองรูปรายงาน" สร้างไว้) ด้วยสิทธิ์อ่านอย่างเดียว
// หรือเลือกไฟล์ของแปลงเดียว (รายการรูป.csv + รูป) ทีละชุดก็ได้ ไม่ต้องเลือกโฟลเดอร์ — 19 ธ.ค. 2569
// อัปไฟล์กลับเข้า storage ที่ path เดิมตาม รายการรูป.csv (ไม่เขียนทับไฟล์ที่มีอยู่) แล้วผูกกลับเข้ารายงานเดิมผ่าน API
import { useState, type ChangeEvent } from "react";
import Link from "next/link";
import { ChevronLeft, HardDriveUpload, CheckCircle2 } from "lucide-react";
import GlassCard from "@/components/GlassCard";
import { supabase } from "@/lib/supabase";
import { useCurrentUser } from "@/lib/user-context";

const TOP_NAME = "AVIVA ONE รูปรายแปลง";
const NO_CODE = "ไม่มีรหัส";
const ORPHAN_CAPTION = "(ไม่ได้ผูกกับรายงาน)";
const BUCKET = "document-attachments";
const API = "/api/admin/restore-plot-photos";

type CsvRow = { plot: string; date: string; fileName: string; caption: string; path: string };
type Res = { path: string; status: "linked" | "exists" | "skipped"; reason?: string };

// อ่าน CSV ที่หน้าสำรองเขียน (ทุกช่องอยู่ในเครื่องหมายคำพูด "" = " ภายใน)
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

export default function RestorePlotPhotosPage() {
  const user = useCurrentUser();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [top, setTop] = useState<any>(null);
  const [plots, setPlots] = useState<string[]>([]);
  const [plot, setPlot] = useState("");
  const [rows, setRows] = useState<CsvRow[]>([]);
  const [msg, setMsg] = useState("");
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(0);
  const [linked, setLinked] = useState(0);
  const [already, setAlready] = useState(0);
  const [fails, setFails] = useState<string[]>([]);
  const [finished, setFinished] = useState(false);
  // โหมดเลือกไฟล์: เก็บไฟล์ที่เลือกสะสมไว้ (เลือกหลายรอบได้) ใช้ชื่อไฟล์เป็นกุญแจ
  const [picked, setPicked] = useState<Map<string, File>>(new Map());

  async function pickFolder() {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    if (!w.showDirectoryPicker) { setMsg("เบราว์เซอร์นี้เลือกโฟลเดอร์ไม่ได้ — ใช้ Chrome หรือ Edge บนคอมพิวเตอร์"); return; }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let root: any;
    try { root = await w.showDirectoryPicker({ mode: "read" }); } catch { return; }
    let t = root;
    if (root.name !== TOP_NAME) {
      try { t = await root.getDirectoryHandle(TOP_NAME); } catch { setMsg(`ไม่พบโฟลเดอร์ "${TOP_NAME}" — เลือกโฟลเดอร์นี้ หรือโฟลเดอร์ที่มีโฟลเดอร์นี้อยู่ข้างใน`); return; }
    }
    const list: string[] = [];
    for await (const [name, h] of t.entries()) {
      if (h.kind !== "directory") continue;
      try { await h.getFileHandle("รายการรูป.csv"); list.push(name); } catch { /* ไม่ใช่โฟลเดอร์แปลง */ }
    }
    list.sort();
    setTop(t); setPlots(list); setMsg(list.length ? "" : "ไม่พบโฟลเดอร์แปลงที่มีไฟล์ รายการรูป.csv");
  }

  function csvRows(text: string): CsvRow[] {
    return parseCsv(text).slice(1).filter(r => r.length >= 6)
      .map(r => ({ plot: r[0], date: r[1], fileName: r[2], caption: r[4], path: r[5] }));
  }

  async function pickFiles(e: ChangeEvent<HTMLInputElement>) {
    const list = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!list.length) return;
    const next = new Map(picked);
    let csv: CsvRow[] | null = null;
    for (const f of list) {
      if (f.name === "รายการรูป.csv") csv = csvRows(await f.text());
      else next.set(f.name, f);
    }
    if (csv) {
      const plots = Array.from(new Set(csv.map(r => r.plot)));
      if (plots.length !== 1) { setMsg("ไฟล์ รายการรูป.csv ต้องเป็นของแปลงเดียว"); return; }
      setPlot(plots[0]); setRows(csv); setFinished(false); setFails([]); setDone(0); setLinked(0); setAlready(0);
    }
    setPicked(next); setMsg("");
  }

  const fileMode = !top;
  const missing = fileMode ? rows.filter(r => !picked.has(r.fileName)).length : 0;

  async function choosePlot(p: string) {
    setPlot(p); setRows([]); setFinished(false); setFails([]); setDone(0); setLinked(0); setAlready(0);
    const dir = await top.getDirectoryHandle(p);
    const text = await (await (await dir.getFileHandle("รายการรูป.csv")).getFile()).text();
    setRows(csvRows(text));
  }

  async function token() {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? "";
  }

  async function restore() {
    if (!confirm(`เรียกคืนรูปแปลง ${plot} จำนวน ${rows.length} รูปกลับเข้าแอป?\nพื้นที่เก็บไฟล์ในแอปจะเพิ่มขึ้นตามขนาดรูป`)) return;
    setRunning(true); setFinished(false); setFails([]); setDone(0); setLinked(0); setAlready(0);
    const dir = top ? await top.getDirectoryHandle(plot) : null;
    const sub = new Map<string, unknown>();
    const fl: string[] = [];
    const toLink: { path: string; caption: string }[] = [];

    const one = async (r: CsvRow) => {
      const prefix = `${BUCKET}/`;
      if (!r.path.startsWith(prefix)) throw new Error("ไม่ใช่ไฟล์ใน document-attachments");
      const path = r.path.slice(prefix.length);
      if (!path.startsWith("rpt-") || path.includes("/")) throw new Error("ไม่ใช่รูปรายงาน");
      let file: File;
      if (dir) {
        let d = dir;
        if (plot === NO_CODE) {
          if (!sub.has(r.date)) sub.set(r.date, await dir.getDirectoryHandle(r.date));
          d = sub.get(r.date);
        }
        file = await (await d.getFileHandle(r.fileName)).getFile();
      } else {
        const f = picked.get(r.fileName);
        if (!f) throw new Error("ยังไม่ได้เลือกไฟล์นี้");
        file = f;
      }
      if (file.size === 0) throw new Error("ไฟล์สำรองว่าง (0 ไบต์)");
      const { error } = await supabase.storage.from(BUCKET).upload(path, file, { upsert: false, contentType: file.type || "image/jpeg" });
      // มีไฟล์อยู่แล้ว = ไม่ต้องอัปซ้ำ (ไม่เขียนทับ) ไปผูกรายงานต่อได้เลย
      if (error && !/exists|duplicate/i.test(error.message)) throw new Error(error.message);
      if (r.caption !== ORPHAN_CAPTION) toLink.push({ path, caption: r.caption });
    };

    const queue = [...rows];
    const worker = async () => {
      while (queue.length) {
        const r = queue.shift()!;
        try { await one(r); } catch (e) { fl.push(`${r.fileName}: ${e instanceof Error ? e.message : e}`); }
        setDone(v => v + 1);
      }
    };
    await Promise.all([worker(), worker(), worker()]);

    for (let i = 0; i < toLink.length; i += 50) {
      const res = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await token()}` },
        body: JSON.stringify({ items: toLink.slice(i, i + 50) }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { fl.push(`ผูกรายงานไม่สำเร็จ: ${j.error ?? res.status}`); continue; }
      for (const x of (j.results ?? []) as Res[]) {
        if (x.status === "linked") setLinked(v => v + 1);
        else if (x.status === "exists") setAlready(v => v + 1);
        else fl.push(`${x.path}: ${x.reason}`);
      }
    }
    setFails(fl); setRunning(false); setFinished(true);
  }

  if (!user?.isAdmin) return <div className="p-6 text-aviva-secondary">หน้านี้สำหรับผู้บริหาร (CEO/COO/admin) เท่านั้น</div>;

  return (
    <div className="min-h-screen bg-aviva-bg pb-24">
      <div className="sticky top-0 z-40 bg-aviva-bg/95 backdrop-blur-sm border-b border-aviva-gold/10 px-4 pt-12 pb-4">
        <div className="max-w-lg mx-auto flex items-center gap-3">
          <Link href="/settings" className="p-2 rounded-xl bg-aviva-card border border-aviva-gold/10"><ChevronLeft size={18} className="text-aviva-secondary" /></Link>
          <div className="flex items-center gap-2"><HardDriveUpload size={18} className="text-emerald-400" /><h1 className="text-lg font-bold text-aviva-text">เรียกคืนรูปแปลงจาก OneDrive</h1></div>
        </div>
      </div>
      <div className="px-4 py-6 max-w-lg mx-auto space-y-4">
        <GlassCard className="p-4 space-y-2">
          <p className="text-sm text-aviva-text">นำรูปรายงานของแปลงที่ย้ายออกไปแล้วกลับเข้าแอป ผูกกับรายงานวันเดิม</p>
          <p className="text-xs text-aviva-secondary">ใช้ Chrome หรือ Edge บนคอมที่มี OneDrive · เลือกโฟลเดอร์ &quot;{TOP_NAME}&quot; · ไม่ลบหรือเขียนทับไฟล์ใด ๆ</p>
        </GlassCard>
        {!top && !plot && <button onClick={pickFolder} className="w-full py-3 rounded-xl bg-aviva-gold text-black font-semibold">เลือกโฟลเดอร์สำรอง</button>}
        {!top && (
          <GlassCard className="p-4 space-y-2">
            <p className="text-sm text-aviva-text">หรือเลือกไฟล์ของแปลงเดียว: ไฟล์ รายการรูป.csv กับรูปในโฟลเดอร์แปลงนั้น (เลือกทีละหลายรอบได้)</p>
            <input type="file" multiple accept=".csv,image/*" aria-label="เลือกไฟล์สำรองของแปลง" onChange={pickFiles} className="block w-full text-xs text-aviva-secondary" />
            {plot && <p className="text-xs text-aviva-secondary">เลือกรูปแล้ว {rows.length - missing}/{rows.length}</p>}
          </GlassCard>
        )}
        {top && !plot && (
          <GlassCard className="p-4 space-y-2">
            <p className="text-sm text-aviva-text">เลือกแปลงที่จะเรียกคืน</p>
            <div className="grid grid-cols-3 gap-2">
              {plots.map(p => <button key={p} onClick={() => choosePlot(p)} className="py-2 rounded-lg bg-aviva-card border border-aviva-gold/20 text-sm text-aviva-text">{p}</button>)}
            </div>
          </GlassCard>
        )}
        {plot && (
          <GlassCard className="p-4 space-y-3">
            <p className="text-sm text-aviva-text">แปลง {plot} · ในไฟล์สำรองมี {rows.length} รูป</p>
            {!running && !finished && rows.length > 0 && missing === 0 && (
              <button onClick={restore} className="w-full py-3 rounded-xl bg-emerald-500 text-white font-semibold">เรียกคืนรูปแปลง {plot}</button>
            )}
            {(running || finished) && <p className="text-xs text-aviva-secondary">อัปโหลดแล้ว {done}/{rows.length} · ผูกกลับรายงาน {linked} · มีอยู่แล้ว {already}</p>}
            {finished && fails.length === 0 && <p className="text-sm text-green-400 flex items-center gap-1"><CheckCircle2 size={16} />เรียกคืนครบแล้ว</p>}
            {finished && fails.length > 0 && (
              <div className="text-xs text-rose-400 space-y-1">
                <p>ไม่สำเร็จ {fails.length} รายการ (กดเรียกคืนซ้ำได้ ระบบข้ามรูปที่คืนแล้ว)</p>
                {fails.slice(0, 20).map(f => <p key={f} className="break-all">{f}</p>)}
              </div>
            )}
            {!running && <button onClick={() => { setPlot(""); setRows([]); setFinished(false); setPicked(new Map()); }} className="w-full py-2 text-xs text-aviva-secondary">เลือกแปลงอื่น</button>}
          </GlassCard>
        )}
        {msg && <p className="text-sm text-amber-400">{msg}</p>}
      </div>
    </div>
  );
}

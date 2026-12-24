-- v8.29 (Pom สั่ง 24 ธ.ค. 2569): ผู้ตรวจเงินเข้า (Maker-Checker) ของงวดลูกค้า
-- เดิม: ฝ่ายขายกด "ยืนยันชำระ" เองได้ทันที (57 งวดที่รับแล้ว ฝ่ายขายกด 55) และ JV ลงไม่ผ่านแบบเงียบ
-- ใหม่: ฝ่ายขาย "แจ้งรับเงิน + แนบสลิป" → สถานะ pending_verify → CEO ตรวจในหน้าอนุมัติ
--       → server (/api/payments/verify) เปลี่ยนเป็น paid + ลงรายการเงิน + ลง JV
-- ⚠️ ต้องรัน migration นี้ "ก่อน" ขึ้นโค้ด v8.29 (โค้ดใหม่เขียนสถานะ pending_verify)
-- rollback: drop trigger + function ด้านล่าง · คืน check constraint เดิม (pending/paid/overdue)
--           คอลัมน์ใหม่ปล่อยไว้ได้ (ไม่มีโค้ดเดิมอ่าน)

alter table public.customer_installments
  add column if not exists slip_url text,
  add column if not exists reported_by text,
  add column if not exists reported_by_user_id uuid,
  add column if not exists reported_at timestamptz,
  add column if not exists verified_by text,
  add column if not exists verified_at timestamptz;

alter table public.customer_installments drop constraint customer_installments_status_check;
alter table public.customer_installments add constraint customer_installments_status_check
  check (status = any (array['pending','pending_verify','paid','overdue']));

-- ผู้ใช้ที่ล็อกอิน (ทุกบทบาท) เปลี่ยนงวดเป็น "paid" หรือแก้งวดที่ paid แล้วจากเบราว์เซอร์ไม่ได้
-- ต้องผ่าน server ที่ตรวจว่าเป็นผู้ตรวจ (service_role) เท่านั้น · SQL editor/migration (ไม่มี jwt) ไม่โดนบล็อก
create or replace function public.guard_customer_installment_paid()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  r text := coalesce(auth.role(), '');
begin
  if r not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'INSERT' and new.status = 'paid' then
    raise exception 'งวดที่รับเงินแล้วต้องยืนยันผ่านหน้าอนุมัติเท่านั้น';
  end if;
  if tg_op = 'UPDATE' then
    if old.status = 'paid' then
      raise exception 'งวดนี้ยืนยันรับเงินแล้ว แก้ไขไม่ได้ — แจ้งผู้ตรวจเงินเข้า';
    end if;
    if new.status = 'paid' then
      raise exception 'การยืนยันรับเงินต้องทำผ่านหน้าอนุมัติเท่านั้น';
    end if;
    if old.status = 'pending_verify' and new.amount is distinct from old.amount then
      raise exception 'งวดนี้รอผู้ตรวจเงินเข้าอยู่ แก้ยอดไม่ได้จนกว่าจะตรวจเสร็จ';
    end if;
    if new.verified_by is distinct from old.verified_by or new.verified_at is distinct from old.verified_at then
      raise exception 'ช่องผู้ตรวจเงินเข้าแก้จากหน้านี้ไม่ได้';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_customer_installment_paid on public.customer_installments;
create trigger trg_guard_customer_installment_paid
  before insert or update on public.customer_installments
  for each row execute function public.guard_customer_installment_paid();

-- เลขเอกสาร "แจ้งรับเงินงวด" RCV-ปปดด-ลำดับ (ใช้ RPC next_doc_number เดิม)
insert into public.document_sequences (workflow_type, prefix, year, month, last_seq, total_issued, updated_at)
select 'Payment_Receipt', 'RCV', 2026, 12, 0, 0, now()
where not exists (select 1 from public.document_sequences where workflow_type = 'Payment_Receipt');

-- ใบ "แจ้งรับเงินงวด" อนุมัติ/ตีกลับได้ผ่าน /api/payments/verify เท่านั้น (กันหน้าอนุมัติอื่นกด Approved
-- แล้วงวดค้าง "รอตรวจ" โดยไม่ได้ลงบัญชี)
create or replace function public.guard_payment_receipt_approval()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') in ('authenticated', 'anon')
     and new.workflow_type = 'Payment_Receipt'
     and new.action_taken is distinct from old.action_taken then
    raise exception 'ใบแจ้งรับเงินต้องตรวจผ่านหน้าอนุมัติ (ผู้ตรวจเงินเข้า) เท่านั้น';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_payment_receipt_approval on public.approval_logs;
create trigger trg_guard_payment_receipt_approval
  before update on public.approval_logs
  for each row execute function public.guard_payment_receipt_approval();

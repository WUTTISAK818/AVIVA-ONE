-- P1-3 (Pom อนุมัติ 14 และ 22 ธ.ค. 2569): เลิกใช้ policy เขียนแบบ true บน 9 ตาราง
-- ใช้กับฐานข้อมูลจริงแล้ว (ชื่อ migration: tighten_rls_9_tables)
-- rollback: สร้าง policy เดิมคืน (ALL/true ให้ authenticated) ตามชื่อที่ DROP ด้านล่าง

-- งวดลูกค้า (ลบ = manager เท่านั้น ตาม policy เดิมที่คงไว้)
drop policy customer_installments_auth on public.customer_installments;
create policy ci_select on public.customer_installments for select to authenticated using (can_see_leads() or can_view_finance());
create policy ci_insert on public.customer_installments for insert to authenticated with check (can_edit_leads() or can_view_finance());
create policy ci_update on public.customer_installments for update to authenticated using (can_edit_leads() or can_view_finance()) with check (can_edit_leads() or can_view_finance());

-- รายการการเงิน (ฝ่ายขายบันทึกรับเงินจองได้ แต่ดู/แก้ไม่ได้)
drop policy authenticated_read_finance on public.finance_transactions;
drop policy authenticated_insert_finance on public.finance_transactions;
drop policy authenticated_update_finance on public.finance_transactions;
create policy ft_select on public.finance_transactions for select to authenticated using (can_view_finance());
create policy ft_insert on public.finance_transactions for insert to authenticated with check (can_view_finance() or can_edit_leads());
create policy ft_update on public.finance_transactions for update to authenticated using (can_view_finance()) with check (can_view_finance());

-- งวดผู้รับเหมา
drop policy installments_insert_auth on public.contractor_installments;
drop policy installments_update_auth on public.contractor_installments;
create policy con_insert on public.contractor_installments for insert to authenticated
  with check (is_app_manager() or can_view_finance() or auth_role() = 'engineer' or auth_dept() = 'ฝ่ายก่อสร้าง');
create policy con_update on public.contractor_installments for update to authenticated
  using (is_app_manager() or can_view_finance() or auth_role() = 'engineer' or auth_dept() = 'ฝ่ายก่อสร้าง')
  with check (is_app_manager() or can_view_finance() or auth_role() = 'engineer' or auth_dept() = 'ฝ่ายก่อสร้าง');

drop policy authenticated_all on public.revenue_recognition;
create policy rr_all on public.revenue_recognition for all to authenticated
  using (can_view_finance() or can_edit_leads()) with check (can_view_finance() or can_edit_leads());

drop policy loan_app_auth_all on public.loan_applications;
create policy loan_select on public.loan_applications for select to authenticated using (can_see_leads());
create policy loan_insert on public.loan_applications for insert to authenticated with check (can_edit_leads() or can_view_finance());
create policy loan_update on public.loan_applications for update to authenticated using (can_edit_leads() or can_view_finance()) with check (can_edit_leads() or can_view_finance());
create policy loan_delete on public.loan_applications for delete to authenticated using (is_app_manager());

drop policy authenticated_delete_houses on public.houses;
drop policy authenticated_insert_houses on public.houses;
drop policy authenticated_update_houses on public.houses;
create policy houses_insert on public.houses for insert to authenticated with check (is_app_manager());
create policy houses_update on public.houses for update to authenticated
  using (can_edit_leads() or can_view_finance() or auth_role() = 'engineer' or auth_dept() = 'ฝ่ายก่อสร้าง')
  with check (can_edit_leads() or can_view_finance() or auth_role() = 'engineer' or auth_dept() = 'ฝ่ายก่อสร้าง');

-- รายงานประจำวัน: อ่านได้เหมือนเดิม แก้ได้เฉพาะเจ้าของรายงานหรือผู้บริหาร
drop policy wri_access on public.work_report_items;
create policy wri_select on public.work_report_items for select to authenticated using (true);
create policy wri_write on public.work_report_items for all to authenticated
  using (exists (select 1 from public.work_reports r where r.id = report_id and (lower(r.user_email) = auth_email() or is_app_manager())))
  with check (exists (select 1 from public.work_reports r where r.id = report_id and (lower(r.user_email) = auth_email() or is_app_manager())));
drop policy wra_access on public.work_report_attachments;
create policy wra_select on public.work_report_attachments for select to authenticated using (true);
create policy wra_write on public.work_report_attachments for all to authenticated
  using (exists (select 1 from public.work_reports r where r.id = report_id and (lower(r.user_email) = auth_email() or is_app_manager())))
  with check (exists (select 1 from public.work_reports r where r.id = report_id and (lower(r.user_email) = auth_email() or is_app_manager())));

drop policy lineconv_all_auth on public.line_conversations;
create policy lineconv_staff on public.line_conversations for all to authenticated
  using (can_edit_leads()) with check (can_edit_leads());

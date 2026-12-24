import { requireLogin } from "@/lib/require-login";
import { verifyAuth } from "@/lib/api-auth";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

// ฟิลด์ที่ PATCH แก้ได้ — ห้าม approved_date/created_by/id ฯลฯ
const PATCH_FIELDS = [
  "title", "description", "assigned_to", "priority", "due_date",
  "progress_pct", "expected_complete_date", "started_date", "completed_date",
  "developer_notes", "manager_notes", "related_commits", "related_pr_url",
  "deploy_version", "deployed_date", "estimated_hours", "department", "category",
] as const;
// สถานะที่ผู้ทำงานตั้งเองได้ — อนุมัติ/ปฏิเสธ ต้องผ่าน PUT (ผู้จัดการ) เท่านั้น
const PATCH_STATUSES = ["pending", "in_progress", "completed"];

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL || "",
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || ""
);

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const denied = await requireLogin(req);
  if (denied) return denied;
  try {
    const { id } = await params;
    const { data, error } = await supabase
      .from("tasks_features")
      .select("*")
      .eq("id", id)
      .single();

    if (error) throw error;

    return NextResponse.json({ success: true, data });
  } catch (error) {
    console.error("[Tasks API] GET error:", error);
    return NextResponse.json({ success: false, error: String(error) }, { status: 500 });
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const denied = await requireLogin(req);
  if (denied) return denied;
  try {
    const { id } = await params;
    const body = (await req.json()) as Record<string, unknown>;

    const updates: Record<string, unknown> = {};
    for (const key of PATCH_FIELDS) {
      if (key in body) updates[key] = body[key];
    }
    if ("status" in body) {
      if (typeof body.status !== "string" || !PATCH_STATUSES.includes(body.status)) {
        return NextResponse.json({ success: false, error: "สถานะนี้ต้องให้ผู้จัดการอนุมัติ" }, { status: 403 });
      }
      updates.status = body.status;
    }

    const { data, error } = await supabase
      .from("tasks_features")
      .update({
        ...updates,
        updated_at: new Date().toISOString(),
      })
      .eq("id", id)
      .select()
      .single();

    if (error) throw error;

    return NextResponse.json({ success: true, data });
  } catch (error) {
    console.error("[Tasks API] PATCH error:", error);
    return NextResponse.json({ success: false, error: String(error) }, { status: 500 });
  }
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  // อนุมัติ/ปฏิเสธ เฉพาะผู้จัดการขึ้นไป
  const { error: authError } = await verifyAuth(req, ["manager"]);
  if (authError) return NextResponse.json({ success: false, error: authError }, { status: 403 });
  try {
    const { id } = await params;
    const body = await req.json();
    const action = body.action; // 'approve' or 'reject'

    if (action === "approve") {
      const { data, error } = await supabase
        .from("tasks_features")
        .update({
          status: "approved",
          approved_date: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", id)
        .select()
        .single();

      if (error) throw error;
      return NextResponse.json({ success: true, data });
    } else if (action === "reject") {
      const { data, error } = await supabase
        .from("tasks_features")
        .update({
          status: "rejected",
          updated_at: new Date().toISOString(),
        })
        .eq("id", id)
        .select()
        .single();

      if (error) throw error;
      return NextResponse.json({ success: true, data });
    } else {
      return NextResponse.json({ success: false, error: "Invalid action" }, { status: 400 });
    }
  } catch (error) {
    console.error("[Tasks API] PUT error:", error);
    return NextResponse.json({ success: false, error: String(error) }, { status: 500 });
  }
}

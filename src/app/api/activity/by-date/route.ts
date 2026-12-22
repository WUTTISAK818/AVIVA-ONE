import { requireLogin } from "@/lib/require-login";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const denied = await requireLogin(req);
  if (denied) return denied;
  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL || "",
    process.env.SUPABASE_SERVICE_ROLE_KEY || ""
  );

  try {
    const { searchParams } = new URL(req.url);
    const date = searchParams.get("date");

    if (!date) {
      return NextResponse.json(
        { success: false, error: "date parameter required" },
        { status: 400 }
      );
    }

    const { data, error } = await supabase
      .from("daily_activity_log")
      .select(`
        *,
        activity_comments (
          id,
          user_name,
          comment_text,
          created_at
        )
      `)
      .eq("activity_date", date)
      .order("created_at", { ascending: false });

    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 400 });
    }

    return NextResponse.json({ success: true, data });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err.message }, { status: 500 });
  }
}

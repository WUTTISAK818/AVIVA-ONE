import { supabase } from "@/lib/supabase";

// fetch ที่แนบ token ของผู้ใช้ที่ล็อกอินอยู่ — ใช้กับ /api ที่ตรวจล็อกอิน
export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const { data } = await supabase.auth.getSession();
  const headers = new Headers(init.headers);
  const token = data.session?.access_token;
  if (token && !headers.has("Authorization")) headers.set("Authorization", `Bearer ${token}`);
  return fetch(input, { ...init, headers });
}

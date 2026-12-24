import { syncHikvisionAttendance } from '@/lib/hikvision-cronjob';

/**
 * Vercel Cron: Every 5 minutes
 * Syncs attendance data from Hikvision fingerprint scanner
 */
export async function GET(request: Request) {
  // Verify cron secret — fail-closed ถ้าไม่ได้ตั้ง CRON_SECRET
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return Response.json(
      { error: 'Unauthorized' },
      { status: 401 }
    );
  }

  const result = await syncHikvisionAttendance();
  return new Response(result.body, { status: result.statusCode });
}

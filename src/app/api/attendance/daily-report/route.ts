import { getDailyAttendance } from '@/lib/attendance-service';
import { requireLogin } from '@/lib/require-login';

export async function GET(request: Request) {
  const denied = await requireLogin(request);
  if (denied) return denied;
  try {
    const { searchParams } = new URL(request.url);
    const date = searchParams.get('date');

    if (!date) {
      return Response.json(
        { error: 'date parameter is required (YYYY-MM-DD)' },
        { status: 400 }
      );
    }

    const result = await getDailyAttendance(date);

    if (!result.ok) {
      return Response.json(
        { error: result.error },
        { status: 400 }
      );
    }

    return Response.json({ success: true, data: result.data });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : 'Server error' },
      { status: 500 }
    );
  }
}

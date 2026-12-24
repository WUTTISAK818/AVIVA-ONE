import { NextRequest } from 'next/server';
import { recordCheckIn } from '@/lib/attendance-service';
import { verifyAuth } from '@/lib/api-auth';

export async function POST(request: NextRequest) {
  // ลงเวลาแทนพนักงานได้เฉพาะผู้จัดการขึ้นไป
  const { error: authError } = await verifyAuth(request, ['manager']);
  if (authError) {
    return Response.json({ error: authError }, { status: 403 });
  }
  try {
    const { employee_id, device_id } = await request.json();

    if (!employee_id) {
      return Response.json(
        { error: 'employee_id is required' },
        { status: 400 }
      );
    }

    const result = await recordCheckIn(employee_id, device_id);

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

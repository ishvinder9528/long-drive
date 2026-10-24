import { NextResponse } from 'next/server';
import { getTracks, YouTubeError } from '@/lib/youtube';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const data = await getTracks();
    return NextResponse.json(data, {
      headers: { 'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400' },
    });
  } catch (e) {
    if (e instanceof YouTubeError) {
      const status = e.reason === 'missing_key' ? 503 : e.status === 404 ? 404 : 502;
      return NextResponse.json(
        { error: e.reason ?? 'youtube_error', message: e.message },
        { status, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    return NextResponse.json(
      { error: 'unknown', message: 'Something went wrong on the server.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}

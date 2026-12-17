import { NextResponse } from 'next/server';
import { getTrackRecord } from '../../../lib/trackRecord';
import { MODEL_VERSION } from '../../../lib/engine/confluence';

export const dynamic = 'force-dynamic';

let cache = { at: 0, key: '', data: null };

// Public, aggregate-only performance of past signals (no user data).
export async function GET(request) {
  const all = new URL(request.url).searchParams.get('all') === '1';
  const key = all ? 'all' : MODEL_VERSION;
  if (cache.data && cache.key === key && Date.now() - cache.at < 10 * 60 * 1000) {
    return NextResponse.json(cache.data);
  }
  try {
    const record = await getTrackRecord({ modelVersion: all ? undefined : MODEL_VERSION });
    const data = { modelVersion: all ? 'all' : MODEL_VERSION, ...record, generatedAt: new Date().toISOString() };
    cache = { at: Date.now(), key, data };
    return NextResponse.json(data);
  } catch (err) {
    console.error('[TrackRecord]', err.message);
    return NextResponse.json({ error: 'Track record is temporarily unavailable.' }, { status: 503 });
  }
}

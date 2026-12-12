import { enforceRateLimit } from '@/lib/rateLimit';
import { NextResponse } from 'next/server';
import { getUploadUrl } from '@/lib/cloudflare';
import { adminSupabase } from '@/lib/supabase';
import { getBearerToken, isAllowedImageContentType, sanitizeUploadFileName } from '@/lib/uploadPolicy.mjs';

export async function POST(request) {
  try {
    const { fileName, contentType } = await request.json();

    if (!fileName || !contentType) {
      return NextResponse.json({ error: 'Missing fileName or contentType' }, { status: 400 });
    }

    if (!isAllowedImageContentType(contentType)) {
      return NextResponse.json({ error: 'Invalid file type. Only images are allowed.' }, { status: 400 });
    }

    const token = getBearerToken(request);
    if (!token) {
      console.log("[Upload URL] Missing auth header");
      return NextResponse.json({ error: 'Unauthorized - Missing auth header' }, { status: 401 });
    }
    
    // Fix #3: Use adminSupabase (service role) for consistent server-side auth validation
    const { data: { user }, error } = await adminSupabase.auth.getUser(token);
    
    if (error || !user) {
      console.error("[Upload URL] Supabase auth error:", error);
      return NextResponse.json({ error: `Unauthorized: ${error?.message || 'User not found'}` }, { status: 401 });
    }


    const limit = await enforceRateLimit({ namespace: 'upload-url', identifier: user.id, proposed: true });
    if (!limit.success) return limit.response;
    const safeName = sanitizeUploadFileName(fileName);
    const fullFileName = `users/${user.id}/${Date.now()}_${safeName}`;

    const urls = await getUploadUrl(fullFileName, contentType);

    return NextResponse.json(urls);

  } catch (error) {
    console.error('Error generating upload URL:', error);
    return NextResponse.json({ error: 'Failed to generate upload URL' }, { status: 500 });
  }
}

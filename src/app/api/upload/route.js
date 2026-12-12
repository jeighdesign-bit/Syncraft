import { enforceRateLimit } from '@/lib/rateLimit';
import { authenticateRequest } from '@/lib/projectAccess';
import { NextResponse } from "next/server";
import { universalUnavailableResponse } from "@/lib/universalAvailability.mjs";
import { adminSupabase } from "@/lib/supabase";
import { isAllowedStorageUrl, normalizeUserImageUrl } from "@/lib/ssrf";
import { pilotEnabled, SEPARATE_ART_TOOL } from "@/lib/objectLayers/review.mjs";

export async function POST(request) {
  try {
    // ─── Auth: verify token from the request header ───────────────────────────
    // NEVER trust userId from the request body — always verify server-side.
    const { user } = await authenticateRequest(request);
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const limit = await enforceRateLimit({ namespace: 'upload', identifier: user.id, proposed: true });
    if (!limit.success) return limit.response;

    // ─────────────────────────────────────────────────────────────────────────

    const { imageUrl, traceType, projectName } = await request.json();
    const separateArt = traceType === SEPARATE_ART_TOOL;
    if (separateArt && !pilotEnabled) return NextResponse.json({ error: 'Separate Art is unavailable here.' }, { status: 404 });
    const unavailable = universalUnavailableResponse(traceType);
    if (unavailable) return unavailable;

    if (!imageUrl) {
      return NextResponse.json({ error: "No image URL provided" }, { status: 400 });
    }

    const normalizedImageUrl = normalizeUserImageUrl(imageUrl, new URL(request.url).origin);
    if (!isAllowedStorageUrl(normalizedImageUrl, { userId: user.id })) {
      return NextResponse.json({ error: "Invalid image URL: must be from your upload storage." }, { status: 400 });
    }

    // Fix #4: Sanitize projectName — prevent XSS and oversized DB entries
    const safeName = ((projectName || 'Untitled Project').toString())
      .replace(/<[^>]*>/g, '')  // strip any HTML tags
      .replace(/[^\w\s.\-()[\]]/g, '') // allow only safe printable chars
      .trim()
      .slice(0, 100) || 'Untitled Project';

    const normalizedTraceType = traceType === 'bg_remover' ? 'bg_remover'
      : traceType === 'upscale' ? 'upscale'
      : String(traceType || '').startsWith('mockup') ? 'mockup'
      : String(traceType || '').startsWith('universal') ? 'universal'
      : 'logo';
    const aiPrompt = traceType === 'mockup_erase' ? 'ERASE_LOGOS'
      : traceType === 'mockup_preserve' ? 'PRESERVE_LOGOS'
      : traceType === 'universal_erase' ? 'UNIVERSAL_BACKGROUND_ONLY'
      : traceType === 'universal_preserve' ? 'UNIVERSAL_KEEP_ARTWORK'
      : traceType === 'logo' ? 'LOGO_FLATTEN'
      : null;
    const projectRecord = {
      name: safeName,
      original_image_url: normalizedImageUrl,
      trace_type: normalizedTraceType,
      user_id: user.id,
      ai_prompt: aiPrompt,
      ...(separateArt ? { canvas_data: { tool: SEPARATE_ART_TOOL } } : {}),
      ...(normalizedTraceType === 'mockup' ? {
        canvas_data: {
          garment_mode_selection_version: 1,
          garment_mode: aiPrompt || 'PRESERVE_LOGOS',
        },
      } : {}),
      ...(normalizedTraceType === 'universal' ? {
        // Distinguishes a deliberate new mode selection from Universal
        // projects created under the former destructive default.
        canvas_data: {
          universal_mode_selection_version: 2,
          universal_mode: aiPrompt || 'UNIVERSAL_KEEP_ARTWORK',
        },
      } : {}),
    };

    // Save to Supabase database — use verified user.id, NOT body userId
    const { data, error } = await adminSupabase
      .from('projects')
      .insert([projectRecord])
      .select('id')
      .single();

    if (error) {
      console.error("Supabase insert error:", error);
      throw new Error(`Failed to save project to database: ${error.message || JSON.stringify(error)}`);
    }

    // Return the project ID to the frontend
    return NextResponse.json({ success: true, projectId: data.id });

  } catch (error) {
    console.error("Error in upload route:", error);
    return NextResponse.json(
      { error: "Internal Server Error", details: error.message },
      { status: 500 }
    );
  }
}

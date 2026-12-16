import { NextResponse } from "next/server";
import { adminSupabase } from "@/lib/supabase";
import { isAllowedStorageUrl } from "@/lib/ssrf";
import { getProjectAccess, PROJECT_ACCESS } from "@/lib/projectAccess";
import { universalUnavailableResponse } from "@/lib/universalAvailability.mjs";
import { sourceEditPatch } from "@/lib/workspaceSource.mjs";

export const maxDuration = 30;

export async function POST(request) {
  try {
    // ─── Auth: verify the caller owns this project ────────────────────────────
    const authHeader = request.headers.get('authorization');
    if (!authHeader) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const token = authHeader.replace('Bearer ', '').trim();
    const { data: { user }, error: authError } = await adminSupabase.auth.getUser(token);
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized: invalid session' }, { status: 401 });
    }
    // ─────────────────────────────────────────────────────────────────────────

    const { projectId, croppedImageUrl, operation = "crop", sourceUrl } = await request.json();

    if (!projectId || !croppedImageUrl) {
      return NextResponse.json({ error: "Missing required fields (projectId, croppedImageUrl)" }, { status: 400 });
    }

    // Security: validate that croppedImageUrl is from our own R2 bucket only
    // This prevents URL injection attacks where arbitrary URLs get stored in the DB
    if (!isAllowedStorageUrl(croppedImageUrl, { userId: user.id })) {
      console.warn(`[Crop API] Blocked attempt to store unauthorized URL: ${croppedImageUrl}`);
      return NextResponse.json({ error: "Invalid image URL: must be from our storage." }, { status: 400 });
    }

    // Update project in Supabase — only if the user owns it
    const { project: ownedProject } = await getProjectAccess(user.id, projectId, {
      required: PROJECT_ACCESS.EDIT,
      select: 'id,user_id,created_at,trace_type,canvas_data,original_image_url,generated_image_url',
    });
    if (!ownedProject) return NextResponse.json({ error: "Project not found" }, { status: 404 });
    const unavailable = universalUnavailableResponse(ownedProject.trace_type);
    if (unavailable) return unavailable;

    if (operation === "erase" && sourceUrl !== ownedProject.original_image_url) {
      return NextResponse.json({ error: "The source changed. Reopen the project before erasing." }, { status: 409 });
    }
    const baseReset = sourceEditPatch(ownedProject, croppedImageUrl, operation);
    const reset = ownedProject.trace_type === 'universal'
      ? {
          ...baseReset,
          canvas_data: {
            ...baseReset.canvas_data,
            universal_mode_selection_version: 2,
            universal_mode: Number(ownedProject.canvas_data?.universal_mode_selection_version) >= 2
              ? ownedProject.canvas_data?.universal_mode
                || ownedProject.canvas_data?.universal_recovery?.mode
                || 'UNIVERSAL_KEEP_ARTWORK'
              : 'UNIVERSAL_KEEP_ARTWORK',
          },
          credit_deducted: false,
          refunded: false,
        }
      : baseReset;
    const { data: saved, error } = await adminSupabase
      .from('projects')
      .update(reset)
      .eq('id', projectId)
      .eq('original_image_url', ownedProject.original_image_url)
      .select('id')
      .maybeSingle();

    if (error) throw error;
    if (!saved) return NextResponse.json({ error: "The source changed. Reopen the project before editing." }, { status: 409 });

    return NextResponse.json({ success: true, cropped_image_url: croppedImageUrl });

  } catch (error) {
    console.error(`[Crop API Error]:`, error);
    return NextResponse.json({ error: error.message || "Failed to save cropped image" }, { status: 500 });
  }
}

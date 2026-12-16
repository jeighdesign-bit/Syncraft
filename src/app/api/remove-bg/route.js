import { enforceRateLimit, recordLimitEvent } from '@/lib/rateLimit';
import { NextResponse } from "next/server";
import { adminSupabase } from "@/lib/supabase";
import { chargeCreditsVerified, markCreditTransaction, recordProviderUsage, refundCreditVerified } from "@/lib/creditLedger";
import { CREDIT_COST } from "@/lib/pricing";
import { uploadToR2 } from "@/lib/cloudflare";
import { DEFAULT_MAX_IMAGE_BYTES, fetchWithSSRFProtection, getAllowedProviderHosts, getAllowedStorageHosts, isOwnedStorageUrl, validateUrlForSSRF } from "@/lib/ssrf";
import { fal } from "@fal-ai/client";
import { authenticateRequest, getProjectAccess, PROJECT_ACCESS, scopedProjectOperation, updateProjectSource } from "@/lib/projectAccess";
import { universalUnavailableResponse } from "@/lib/universalAvailability.mjs";
import { artworkCutout, finalArtworkRaster } from "@/lib/artworkExport.mjs";

export const runtime = 'nodejs';
export const maxDuration = 120; // Enough time for BG removal + R2 upload

export async function POST(request) {
  let admission;
  let userId = null;
  let projectId = null;
  let chargeTransactionId = null;
  let isOwnerTest = false;
  let workspaceOutput = false;
  try {
    // ─── Auth: verify caller identity server-side ─────────────────────────────
    const { user } = await authenticateRequest(request);
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    userId = user.id;
    // ─────────────────────────────────────────────────────────────────────────────

    const body = await request.json();
    projectId = body.projectId;

    if (!projectId) {
      return NextResponse.json({ error: "Missing projectId" }, { status: 400 });
    }

    // Fetch project AND verify ownership
    const { project, error: accessError } = await getProjectAccess(user.id, projectId, {
      required: PROJECT_ACCESS.EDIT,
    });

    if (!project) {
      return NextResponse.json({ error: accessError }, { status: 404 });
    }
    const unavailable = universalUnavailableResponse(project.trace_type);
    if (unavailable) return unavailable;

    // The standalone tool and Adobe source editor operate on uploads. The
    // extraction workspace must use exactly the raster in Artwork Preview.
    const operation = scopedProjectOperation(request);
    const standalone = project.trace_type === "bg_remover";
    workspaceOutput = !standalone && !operation;
    const source = workspaceOutput ? finalArtworkRaster(project) : project.original_image_url;
    if (!source || source === "REFUNDED") {
      return NextResponse.json({ error: workspaceOutput ? "Generate artwork first." : "No image found to process" }, { status: 400 });
    }
    if (workspaceOutput && body.expectedOutput !== undefined && body.expectedOutput !== source) {
      return NextResponse.json({ error: "The artwork changed. Refresh to preview the latest result." }, { status: 409 });
    }
    const sourceIsOwned = isOwnedStorageUrl(source, { userId: user.id, projectId })
      || isOwnedStorageUrl(source, { userId: project.user_id, projectId });
    if (!sourceIsOwned || !(await validateUrlForSSRF(source, { allowedHosts: getAllowedStorageHosts() }))) {
      return NextResponse.json({ error: "Invalid or unauthorized image URL" }, { status: 400 });
    }

    // ─── Fix #1: Re-processing guard ─────────────────────────────────────────
    // If BG has already been removed, block the request. Do NOT charge again.
    if (standalone && project.generated_image_url) {
      return NextResponse.json({ error: "ALREADY_PROCESSED" }, { status: 409 });
    }
    const existing = workspaceOutput && artworkCutout(project);
    if (existing) {
      return NextResponse.json({ success: true, transparent_image_url: existing, cached: true });
    }
    // ─────────────────────────────────────────────────────────────────────────

    admission = await enforceRateLimit({ feature: 'background', identifier: userId, work: projectId, requestId: request.headers?.get?.("Idempotency-Key") });
    if (!admission.success) return admission.response;
    try {
      const charge = await chargeCreditsVerified({
        idempotencyKey: operation || admission.billingKey,
        userId: user.id,
        projectId,
        feature: "background_removal",
        action: "Background Removal",
        amount: CREDIT_COST.removeBg,
        metadata: { route: "api/remove-bg" },
      });
      if (charge.replayed) return NextResponse.json({ error: 'This request was already submitted. Reopen the project to check its result.', code: 'ALREADY_SUBMITTED' }, { status: 409 });
      chargeTransactionId = charge.transactionId;
      isOwnerTest = charge.isOwnerTest;
    } catch (billingError) {
      if (billingError.code === "INSUFFICIENT_CREDITS" || billingError.code === "PROFILE_NOT_FOUND") {
        return NextResponse.json({ error: "INSUFFICIENT_CREDITS" }, { status: 403 });
      }
      console.error("[Remove BG] Verified charge failed:", billingError);
      return NextResponse.json({ error: "Billing error. Please try again." }, { status: 500 });
    }

    if (!workspaceOutput) {
      await adminSupabase.from('projects').update({ credit_deducted: true }).eq('id', projectId);
    }

    // ============================================================
    // PROCESS WITH FAL.AI (BiRefNet)
    // ============================================================
    console.log(`[Remove BG] Sending to Fal.ai BiRefNet for project ${projectId}...`);
    
    const result = await fal.subscribe("fal-ai/birefnet", {
      input: {
        image_url: source
      },
      logs: true,
      onQueueUpdate: (update) => {
        if (update.status === "IN_PROGRESS") {
          update.logs.map((log) => console.log(log.message));
        }
      },
    });

    await recordProviderUsage({
      creditTransactionId: chargeTransactionId,
      projectId,
      userId,
      provider: "fal",
      endpoint: "fal-ai/birefnet",
      providerRequestId: result?.requestId || null,
      isOwnerTest,
    });

    console.log("[fal.ai RAW Response]:", JSON.stringify(result, null, 2));

    const transparentImageUrl = result?.data?.image?.url || result?.image?.url || result?.data?.image_url;

    if (!transparentImageUrl) {
      throw new Error("Fal.ai returned no image URL. Response: " + JSON.stringify(result));
    }

    console.log("[Remove BG] Received transparent image from Fal:", transparentImageUrl);

    // ============================================================
    // DOWNLOAD FROM FAL AND UPLOAD TO R2 (Permanent Storage)
    // ============================================================
    console.log("[Remove BG] Downloading from Fal to upload to R2...");
    const { response: imageResponse, buffer } = await fetchWithSSRFProtection(transparentImageUrl, {
      allowedHosts: getAllowedProviderHosts(),
      maxBytes: DEFAULT_MAX_IMAGE_BYTES,
      allowedContentTypes: ['image/'],
    });
    if (!imageResponse.ok) throw new Error("Failed to fetch image from Fal.ai");

    const fileName = `projects/${projectId}/bg-removed-${Date.now()}.png`;
    const r2Url = await uploadToR2(buffer, fileName, "image/png");

    console.log("[Remove BG] Saved to R2:", r2Url);

    // ============================================================
    // UPDATE PROJECT IN SUPABASE
    // ============================================================
    if (workspaceOutput) {
      // Do not overwrite newer artwork, export files or edits made during processing.
      const canvas_data = { ...project.canvas_data, background_cutout: { source, url: r2Url } };
      let save = adminSupabase.from("projects").update({ canvas_data }).eq("id", projectId);
      for (const key of ["generated_image_url", "upscaled_image_url", "canvas_data"]) {
        const value = project[key];
        save = value == null ? save.is(key, null) : save.eq(key, key === "canvas_data" ? JSON.stringify(value) : value);
      }
      const { data: saved, error } = await save.select("id").maybeSingle();
      if (error || !saved) throw new Error("Could not save the transparent PNG. Refresh the project and try again.");
    } else {
      const save = adminSupabase.from('projects').update({
        ...(standalone ? {} : { original_image_url: r2Url }),
        generated_image_url: standalone ? r2Url : null,
        upscaled_image_url: null,
        svg_url: null,
        zip_url: null,
        zip_signature: null,
        zip_generated_at: null,
      }).eq('id', projectId);
      const { error } = await updateProjectSource(request, save, project);
      if (error) throw new Error("Failed to update project with new image URL");
    }

    await markCreditTransaction({ transactionId: chargeTransactionId, status: "succeeded" });

    return NextResponse.json({ 
      success: true, 
      transparent_image_url: r2Url, 
      original_image_url: workspaceOutput || standalone ? project.original_image_url : r2Url
    });

  } catch (error) {
    if (error?.status === 429) await recordLimitEvent('provider', 'background');
    console.error("[Remove BG] Error:", error);

    let refunded = false;
    if (chargeTransactionId && userId) {
      try {
        const refund = await refundCreditVerified({
          chargeTransactionId,
          reason: error.message,
          action: "Refund: Background Removal (Error)",
          metadata: { route: "api/remove-bg" },
        });
        refunded = refund.refunded;
        if (refunded && projectId && !workspaceOutput) {
          await adminSupabase.from('projects').update({ refunded: true }).eq('id', projectId);
        }
      } catch (refundErr) {
        console.error('[Remove BG] CRITICAL: Failed to refund credit:', refundErr);
      }
    }

    // ─── Fix #2: Never expose raw internal error messages to the client ─────
    const safeMessage =
      error.message?.toLowerCase().includes('fal') ||
      error.message?.toLowerCase().includes('api') ||
      error.message?.toLowerCase().includes('key') ||
      error.message === 'Unauthorized'
        ? `AI provider authentication failed (Unauthorized/Keys).${refunded ? ' Your credits were refunded automatically.' : ' Please contact support about the credit charge.'}`
        : (error.message || 'Failed to remove background');
    return NextResponse.json({ error: safeMessage, refunded }, { status: 500 });
  } finally {
    await admission?.finish?.();
  }
}

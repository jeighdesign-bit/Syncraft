import { NextResponse } from "next/server";
import { buildGarmentExtractionPrompt, buildGarmentExtractionSystemPrompt } from "@/lib/garmentPromptRules.mjs";
import { buildGarmentExtractionInput } from "@/lib/garmentExtractionConfig.mjs";
import { validateApiKey } from "@/services/b2b/authService";
import { enforceRateLimit, recordLimitEvent } from '@/lib/rateLimit';
import { reserveGeneration, settleGeneration } from "@/services/b2b/billingService";
import { fetchWithRetry } from "@/lib/fetchWithRetry";
import { ESRGAN_ENDPOINT, esrganUpscaleInput } from "@/lib/esrganUpscale.mjs";
import { RECRAFT_VECTORIZER } from "@/lib/recraftVectorizer.mjs";
import { fetchWithSSRFProtection, getAllowedProviderHosts, DEFAULT_MAX_UPSCALED_IMAGE_BYTES } from "@/lib/ssrf";
import { universalUnavailableResponse } from "@/lib/universalAvailability.mjs";

export const runtime = 'nodejs';
export const maxDuration = 120;

const EXTRACTION_AND_UPSCALE_COST_USD = 0.154;

// ==========================================
// PROMPTS
// ==========================================
const PROMPTS = {
  extract_pattern: buildGarmentExtractionPrompt("ERASE_LOGOS"),
  keep_artwork: buildGarmentExtractionPrompt("PRESERVE_LOGOS"),

  logo_trace: `You are a FORENSIC LOGO REPRODUCTION ARTIST. Your task is to create a 100% pixel-accurate, flat vector-ready copy of the logo in this reference image. You are NOT allowed to be creative. You are NOT allowed to simplify, stylize, or interpret. Copy it EXACTLY.

== ACCURACY IS THE ONLY RULE (TARGET: 99%+ MATCH) ==
- Reproduce the logo with MATHEMATICAL EXACTNESS. Every shape, curve, angle, and proportion must be a perfect copy of the reference.
- Every color must be the EXACT same solid flat color as the reference.
- ZERO HALLUCINATION: Do not add any element that does not exist in the reference. Do not remove any element that does exist.`
};

export async function POST(request) {
  let authResult, admission, reservation;
  let completed = false;
  let B2B_CREDIT_COST = 40;
  let B2B_RAW_COST_USD = EXTRACTION_AND_UPSCALE_COST_USD + RECRAFT_VECTORIZER.costUsd;
  let mode = 'keep_artwork';

  try {
    // 1. Authenticate API Key
    const authHeader = request.headers.get('authorization');
    if (!authHeader) {
      return NextResponse.json({ error: 'Missing Authorization header' }, { status: 401 });
    }
    const token = authHeader.replace('Bearer ', '').trim();
    authResult = await validateApiKey(token);

    if (!authResult.isValid) {
      return NextResponse.json({ error: authResult.error }, { status: 401 });
    }

    const { company, apiKeyId } = authResult;

    // 2. Parse Request
    const body = await request.json();
    const { image_url } = body;
    mode = body.mode || 'keep_artwork'; // Default mode
    const unavailable = universalUnavailableResponse(mode);
    if (unavailable) return unavailable;

    if (!['bg_remover', 'keep_artwork', 'extract_pattern', 'logo_trace'].includes(mode)) {
      return NextResponse.json({ error: 'Invalid mode' }, { status: 400 });
    }
    if (typeof image_url !== 'string' || !image_url) {
      return NextResponse.json({ error: "Missing required field: image_url" }, { status: 400 });
    }

    // Set Dynamic Pricing
    if (mode === 'bg_remover') {
      B2B_CREDIT_COST = 5;
      B2B_RAW_COST_USD = 0.002;
    }

    const operation = request.headers.get('Idempotency-Key');
    if (operation !== null && !/^[a-zA-Z0-9:._-]{1,128}$/.test(operation)) {
      return NextResponse.json({ error: 'Invalid Idempotency-Key' }, { status: 400 });
    }
    admission = await enforceRateLimit({ feature: 'b2b', identifier: 'company-' + company.id,
      work: operation || JSON.stringify([mode, image_url]) });
    if (!admission.success) return admission.response;
    const payload = url => ({ success: true, company: company.name, mode, credits_charged: B2B_CREDIT_COST,
      image_url: url, type: mode === 'bg_remover' ? 'image/png' : 'image/svg+xml' });
    reservation = await reserveGeneration({ company: company.id, keyId: apiKeyId, operation,
      image: image_url, mode, cost: B2B_CREDIT_COST });
    if (reservation.status === 'insufficient') return NextResponse.json({ error: 'Insufficient credits' }, { status: 402 });
    if (reservation.status === 'success') return NextResponse.json(payload(reservation.url));
    if (reservation.status !== 'reserved') {
      return NextResponse.json({ error: 'Operation already submitted', status: reservation.status }, { status: 409 });
    }

    if (!process.env.FAL_KEY) throw new Error("FAL_KEY is missing.");
    const { fal } = await import("@fal-ai/client");
    let finalImageUrl = "";

    // ==========================================
    // PIPELINE 1: BACKGROUND REMOVER (Fast & Cheap)
    // ==========================================
    if (mode === 'bg_remover') {
      console.log(`[B2B - ${company.name}] Starting BiRefNet (Background Remover)...`);
      const bgResult = await fal.subscribe("fal-ai/birefnet", {
        input: { image_url: image_url }
      });
      finalImageUrl = bgResult?.data?.image?.url;
      if (!finalImageUrl) throw new Error("BiRefNet failed to return an image.");
    } 
    // ==========================================
    // PIPELINE 2: VECTOR TRACING (Nano Banana -> ESRGAN -> Recraft Vectorize)
    // ==========================================
    else {
      const finalPrompt = PROMPTS[mode] || PROMPTS['keep_artwork'];
      const sharp = (await import('sharp')).default;
      const extractionInput = buildGarmentExtractionInput({
        imageUrl: image_url,
        prompt: finalPrompt,
        aspectRatio: "auto",
        // B2B packages and their existing 2K generation contract are separate
        // from the consumer workspace's new resolution pricing.
        resolution: "2K",
      });
      if (mode !== 'logo_trace') extractionInput.system_prompt = buildGarmentExtractionSystemPrompt();

      console.log(`[B2B - ${company.name}] Starting Nano Banana 2.1 [${mode}]...`);
      const nanoResult = await fal.subscribe("google/nano-banana-2.1/edit", {
        input: extractionInput,
      });
      const extractedUrl = nanoResult?.data?.images?.[0]?.url;
      if (!extractedUrl) throw new Error("Nano Banana 2.1 failed to return an image.");

      const recraftApiToken = process.env.RECRAFT_API_TOKEN || process.env.RECRAFT_API_KEY;
      if (!recraftApiToken) throw new Error("RECRAFT_API_TOKEN is missing.");

      console.log(`[B2B - ${company.name}] Starting ESRGAN Upscale...`);
      const esrganResult = await fal.subscribe(ESRGAN_ENDPOINT, {
        input: esrganUpscaleInput(extractedUrl, 4),
      });
      const upscaledUrl = esrganResult?.data?.image?.url || esrganResult?.data?.image_url;
      if (!upscaledUrl) throw new Error("ESRGAN failed to return an image.");

      console.log(`[B2B - ${company.name}] Downloading ESRGAN output for vectorization...`);
      const { response: imgRes, buffer: imgBuffer } = await fetchWithSSRFProtection(upscaledUrl, {
        allowedHosts: getAllowedProviderHosts(),
        maxBytes: DEFAULT_MAX_UPSCALED_IMAGE_BYTES,
        allowedContentTypes: ['image/'],
      });
      if (!imgRes.ok) throw new Error("Failed to download upscaled image.");

      const compressedBuffer = await sharp(imgBuffer)
        .resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true })
        .png({ effort: 1 })
        .toBuffer();

      const blob = new Blob([compressedBuffer], { type: 'image/png' });
      const vectorizeFormData = new FormData();
      vectorizeFormData.append('file', blob, 'image.png');
      vectorizeFormData.append('version', RECRAFT_VECTORIZER.version);

      console.log(`[B2B - ${company.name}] Starting Recraft Vectorizer (${RECRAFT_VECTORIZER.version})...`);
      const recraftVectorRes = await fetchWithRetry(`https://external.api.recraft.ai/v1/${RECRAFT_VECTORIZER.endpoint}`, {
        method: "POST",
        headers: { "Authorization": `Bearer ${recraftApiToken}` },
        body: vectorizeFormData,
        signal: AbortSignal.timeout(110000),
      });

      if (!recraftVectorRes.ok) {
        const errText = await recraftVectorRes.text();
        throw new Error(`Recraft Vectorization failed: ${errText}`);
      }

      const vectorData = await recraftVectorRes.json();
      finalImageUrl = vectorData.image.url;
    }

    // ==========================================
    if (!finalImageUrl) throw new Error('Provider output missing');
    completed = true;
    await settleGeneration(reservation.id, finalImageUrl, B2B_RAW_COST_USD);
    return NextResponse.json(payload(finalImageUrl));
  } catch (error) {
    if (error?.status === 429) await recordLimitEvent('provider', 'b2b');
    // Never turn a lost success acknowledgement into a refund.
    if (!completed && reservation?.status === 'reserved') {
      try { await settleGeneration(reservation.id, null, B2B_RAW_COST_USD); }
      catch { console.error('[B2B] Settlement needs review', reservation.id); }
    }
    console.error('[B2B] Generation unavailable', reservation?.id, error.name);
    return NextResponse.json({ error: 'Could not complete generation. Check operation status before retrying.',
      operationId: reservation?.id }, { status: 503 });
  } finally { await admission?.finish?.(); }
}

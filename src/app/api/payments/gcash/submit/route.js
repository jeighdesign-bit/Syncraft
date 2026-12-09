import { NextResponse } from "next/server";
import { MANUAL_PAYMENT_HISTORY_STATUSES } from "@/lib/paymentApprovalRules.mjs";
import { adminSupabase } from "@/lib/supabase";
import { getCreditPlan } from "@/lib/paymentPlans";
import { TEMPORARY_BANK_QR_ENABLED } from "@/lib/paymentMethods.mjs";
import { enforceRateLimit } from "@/lib/rateLimit";

export const runtime = "nodejs";

const MANUAL_BLOCK_DAYS = 7;

function normalizeReference(value) {
  return String(value || "").replace(/\s+/g, "").trim();
}

function isReceiptUrl(value, userId) {
  try {
    const url = new URL(value);
    const storageOrigin = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).origin;
    const receiptPath = `/storage/v1/object/public/payment_proofs/proof_${userId}_`;
    return url.origin === storageOrigin && url.pathname.startsWith(receiptPath)
      && /^\d+\.(png|jpg|webp)$/.test(url.pathname.slice(receiptPath.length));
  } catch {
    return false;
  }
}

export async function POST(request) {
  if (!TEMPORARY_BANK_QR_ENABLED) {
    return NextResponse.json(
      { error: "GoTyme QR submissions are closed. If you already paid, contact support with your receipt." },
      { status: 410 }
    );
  }

  try {
    const authHeader = request.headers.get("authorization");
    if (!authHeader) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const token = authHeader.replace("Bearer ", "").trim();
    const { data: { user }, error: authErr } = await adminSupabase.auth.getUser(token);
    if (authErr || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const rateLimit = await enforceRateLimit({
      namespace: "gcash-submit",
      identifier: user.id,
      max: 5,
      window: "60 m",
      windowMs: 60 * 60_000,
    });
    if (!rateLimit.success) return rateLimit.response;

    const { plan: planKey, referenceNumber, proofUrl } = await request.json();
    const plan = getCreditPlan(planKey);
    const normalizedReference = normalizeReference(referenceNumber);

    if (!plan) {
      return NextResponse.json({ error: "Invalid plan" }, { status: 400 });
    }
    if (!user.email) {
      return NextResponse.json({ error: "Sign in with your Syncraft account email to submit payment." }, { status: 400 });
    }
    if (!isReceiptUrl(proofUrl, user.id)) {
      return NextResponse.json({ error: "Upload your payment receipt." }, { status: 400 });
    }
    if (normalizedReference.length > 100) {
      return NextResponse.json({ error: "Invalid transaction reference." }, { status: 400 });
    }

    const { data: pendingRequest, error: pendingErr } = await adminSupabase
      .from("payment_requests")
      .select("id, created_at")
      .eq("user_id", user.id)
      .eq("status", "pending")
      .maybeSingle();

    if (pendingErr) {
      console.error("[GCash Submit] Pending check failed:", pendingErr);
      return NextResponse.json({ error: "Failed to verify current payment status." }, { status: 500 });
    }

    if (pendingRequest) {
      return NextResponse.json(
        { error: "You already have a payment pending review. Please wait for verification." },
        { status: 409 }
      );
    }

    const since = new Date(Date.now() - MANUAL_BLOCK_DAYS * 24 * 60 * 60_000).toISOString();
    const { data: duplicateApproved, error: duplicateErr } = await adminSupabase
      .from("payment_requests")
      .select("id")
      .eq("user_id", user.id)
      .in("status", MANUAL_PAYMENT_HISTORY_STATUSES)
      .eq(normalizedReference ? "reference_number" : "proof_url", normalizedReference || proofUrl)
      .gte("created_at", since)
      .limit(1)
      .maybeSingle();

    if (duplicateErr) {
      console.error("[Bank QR Submit] Duplicate payment check failed:", duplicateErr);
      return NextResponse.json({ error: "Failed to check for an existing payment." }, { status: 500 });
    }

    if (duplicateApproved) {
      return NextResponse.json(
        { error: "This payment has already been reviewed. Check your balance or contact support with your receipt." },
        { status: 409 }
      );
    }

    const { error: insertErr } = await adminSupabase.from("payment_requests").insert({
      user_id: user.id,
      email: user.email,
      plan: plan.key,
      amount: plan.amount,
      credits: plan.credits,
      reference_number: normalizedReference,
      proof_url: proofUrl,
      status: "pending",
    });

    if (insertErr) {
      console.error("[GCash Submit] Insert failed:", insertErr);
      return NextResponse.json({ error: "Failed to submit payment request." }, { status: 500 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("[GCash Submit] Error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}

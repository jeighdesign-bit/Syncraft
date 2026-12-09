"use client";

import { notFound } from "next/navigation";
import TopUpModal from "@/components/TopUpModal";
import { TEMPORARY_BANK_QR_ENABLED } from "@/lib/paymentMethods.mjs";

export default function ManualGcashPreviewPage() {
  if (process.env.NODE_ENV !== "development" || !TEMPORARY_BANK_QR_ENABLED) notFound();

  return (
    <TopUpModal
      initialStep={2}
      previewOnly
      onClose={() => window.location.assign("/")}
    />
  );
}

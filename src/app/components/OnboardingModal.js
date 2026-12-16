"use client";

import { CREDIT_PLANS } from "@/lib/paymentPlans";
import WorkspaceIntroDialog from "./WorkspaceIntroDialog";
import styles from "./OnboardingModal.module.css";

export default function OnboardingModal({ show, onClose, welcomeCredits = 0 }) {
  if (!show) return null;

  return (
    <WorkspaceIntroDialog
      title="Welcome to Syncraft"
      description="Extract a design from a garment photo or turn a logo into an editable SVG."
      action="Start creating now"
      onClose={onClose}
    >
      <div className={styles.credits}>
        {welcomeCredits > 0 && <strong>{welcomeCredits} free credits added</strong>}
        <span>Plans from {CREDIT_PLANS.tingi.price}</span>
      </div>
    </WorkspaceIntroDialog>
  );
}

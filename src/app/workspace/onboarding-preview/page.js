"use client";

import { notFound, useRouter } from "next/navigation";
import StartScreen from "../../components/StartScreen";
import OnboardingModal from "../../components/OnboardingModal";

export default function OnboardingPreview() {
  const router = useRouter();
  if (process.env.NODE_ENV !== "development") notFound();

  return (
    <>
      <div inert aria-hidden="true">
        <StartScreen workspaceRoute sessionPending />
      </div>
      <OnboardingModal show welcomeCredits={12} onClose={() => router.replace("/workspace?from=onboarding-preview")} />
    </>
  );
}

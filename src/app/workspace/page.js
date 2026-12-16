import { redirect } from "next/navigation";
import { createClient } from "@/utils/supabase/server";
import { createAdminClient } from "@/utils/supabase/service";
import StartScreen from "../components/StartScreen";
import WorkspaceSessionRecovery from "./WorkspaceSessionRecovery";
import { canRetrySessionCheck } from "@/lib/authNavigation.mjs";

// Only display a bonus that was actually posted to this account's ledger.
async function recentWelcomeCredits(user) {
  const confirmedAt = Date.parse(user.email_confirmed_at);
  const since = Date.now() - 60_000;
  if (!Number.isFinite(confirmedAt) || confirmedAt < since) return 0;

  try {
    const { data, error } = await createAdminClient()
      .from("credit_logs")
      .select("amount")
      .eq("user_id", user.id)
      .eq("idempotency_key", `welcome_credits:${user.id}`)
      .eq("transaction_status", "succeeded")
      .gte("verified_at", new Date(since).toISOString())
      .maybeSingle();
    if (error) throw error;
    return data?.amount ?? 0;
  } catch {
    // A missing welcome message should never block entry to the workspace.
    return 0;
  }
}

export default async function WorkspaceHome() {
  const supabase = await createClient();
  const { data: { user }, error } = await supabase.auth.getUser();

  if (!user) {
    console.warn('[Workspace auth] ' + JSON.stringify({ code: error?.code, status: error?.status, name: error?.name, message: error?.message }));
    if (canRetrySessionCheck(error)) return <WorkspaceSessionRecovery />;
    redirect("/?login=required");
  }

  return <StartScreen workspaceRoute initialUser={user} welcomeCredits={await recentWelcomeCredits(user)} />;
}

import { redirect } from "next/navigation";
import { createClient } from "@/utils/supabase/server";
import StartScreen from "../components/StartScreen";
import WorkspaceSessionRecovery from "./WorkspaceSessionRecovery";
import { canRetrySessionCheck } from "@/lib/authNavigation.mjs";

export default async function WorkspaceHome() {
  const supabase = await createClient();
  const { data: { user }, error } = await supabase.auth.getUser();

  if (!user) {
    console.warn('[Workspace auth] ' + JSON.stringify({ code: error?.code, status: error?.status, name: error?.name, message: error?.message }));
    if (canRetrySessionCheck(error)) return <WorkspaceSessionRecovery />;
    redirect("/?login=required");
  }

  return <StartScreen workspaceRoute initialUser={user} />;
}

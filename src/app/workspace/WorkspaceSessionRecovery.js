"use client";

import { useEffect, useState } from "react";
import StartScreen from "../components/StartScreen";
import { createClient } from "@/utils/supabase/client";
import { canRetrySessionCheck } from "@/lib/authNavigation.mjs";

export default function WorkspaceSessionRecovery() {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [user, setUser] = useState(null);

  useEffect(() => {
    let active = true;
    const timeout = window.setTimeout(() => { if (active) setFailed(true); }, 10000);
    async function check() {
      const { data, error } = await createClient().auth.getUser();
      if (!active) return;
      if (canRetrySessionCheck(error)) setFailed(true);
      else if (error || !data?.user) window.location.replace("/?login=required");
      else setUser(data.user);
    }
    check().catch(() => { if (active) setFailed(true); }).finally(() => window.clearTimeout(timeout));
    return () => { active = false; window.clearTimeout(timeout); };
  }, [attempt]);

  if (user) return <StartScreen workspaceRoute initialUser={user} />;
  return (
    <>
      <div inert aria-busy="true">
        <StartScreen workspaceRoute sessionPending />
      </div>
      <div className="workspace-session-status" role="status">
        {failed ? "We couldn’t verify your session yet." : "Checking your session…"}
        {failed && <button type="button" onClick={() => {
          setFailed(false);
          setAttempt(value => value + 1);
        }}>Try again</button>}
      </div>
    </>
  );
}

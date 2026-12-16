import { authenticateAdminRequest } from "@/lib/adminAuth";
import { adminSupabase } from "@/lib/supabase";
import { CREDIT_PAGE_SIZE, readBalances } from "@/lib/adminCredits.mjs";

const json = (body, status = 200) => Response.json(body, {
  status, headers: { "Cache-Control": "private, no-store", Vary: "Authorization" },
});

export async function GET(request) {
  const auth = await authenticateAdminRequest(request);
  if (!auth.user) return json({ error: auth.error }, auth.status);
  try {
    return json({ balances: await readBalances(adminSupabase) });
  } catch {
    return json({ error: "Unable to verify credit balances." }, 503);
  }
}

// Resolve account details only for the visible rows, never for every balance event.
export async function POST(request) {
  const auth = await authenticateAdminRequest(request);
  if (!auth.user) return json({ error: auth.error }, auth.status);
  const body = await request.json().catch(() => null);
  const ids = body?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > CREDIT_PAGE_SIZE ||
      ids.some(id => typeof id !== "string" || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))) {
    return json({ error: "Invalid account selection." }, 400);
  }
  try {
    const { data, error } = await adminSupabase.from("profiles").select("id")
      .in("id", ids).gt("credits", 0);
    if (error) throw error;
    const accounts = await Promise.all(data.map(async ({ id }) => {
      const { data: account, error: lookupError } = await adminSupabase.auth.admin.getUserById(id);
      if (lookupError || !account?.user) return null;
      return { id, email: account.user.email || null, created_at: account.user.created_at };
    }));
    return json({ accounts: accounts.filter(Boolean) });
  } catch {
    return json({ error: "Unable to load account details." }, 503);
  }
}

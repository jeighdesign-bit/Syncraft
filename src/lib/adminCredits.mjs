export const CREDIT_PAGE_SIZE = 20;

// Page by immutable ID so a change in ranking cannot skip or repeat a row.
export async function readBalances(db) {
  const balances = [];
  let cursor;
  for (;;) {
    let query = db.from("profiles").select("id,credits", { count: "exact" })
      .gt("credits", 0).order("id").limit(1000);
    if (cursor) query = query.gt("id", cursor);
    const { data, count, error } = await query;
    if (error) throw error;
    if (!Array.isArray(data) || count == null || (count && !data.length)) {
      throw new Error("Incomplete credit balances");
    }
    balances.push(...data);
    if (data.length === count) return balances;
    const next = data.at(-1)?.id;
    if (!next || next === cursor) throw new Error("Missing credit page");
    cursor = next;
  }
}

export function creditChange(event) {
  const removed = event.eventType === "DELETE";
  const row = removed ? event.old : event.new;
  if (!row?.id || (!removed && !Number.isSafeInteger(row.credits))) return null;
  return { id: row.id, credits: removed ? 0 : row.credits };
}

// Use absolute balances, so repeated notifications and snapshot replays are safe.
export function applyBalances(previous, changes) {
  const balances = new Map(previous);
  for (const { id, credits } of changes) {
    if (credits > 0) balances.set(id, credits);
    else balances.delete(id);
  }
  return balances;
}

export function rankBalances(balances) {
  const accounts = Array.from(balances, ([id, credits]) => ({ id, credits }));
  accounts.sort((a, b) => b.credits - a.credits || a.id.localeCompare(b.id));
  return { accounts, total: accounts.reduce((sum, row) => sum + row.credits, 0) };
}

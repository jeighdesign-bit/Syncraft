import { countsAsManualRevenue } from "./paymentApprovalRules.mjs";

const manilaDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Manila",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function dayKey(value) {
  const date = new Date(value);
  if (!value || !Number.isFinite(date.getTime())) throw new Error("Missing payment date");
  return manilaDay.format(date);
}

// Supabase can cap a response below the requested page size. Advance by the
// last unique ID and verify the count before publishing any totals.
async function readAll(db, table, columns, actions) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const rows = [];
    let expected;
    do {
      let query = db.from(table).select(columns, { count: "exact" }).order("id").limit(1000);
      if (actions) query = query.in("action", actions);
      if (rows.length) query = query.gt("id", rows.at(-1).id);
      const { data, count, error } = await query;
      if (error) throw error;
      if (!Array.isArray(data) || count == null) throw new Error("Incomplete " + table);
      expected ??= count;
      if (rows.length + count !== expected || (!data.length && count)) break;
      rows.push(...data);
      if (rows.length === expected) return rows;
    } while (rows.length < expected);
  }
  throw new Error("Payment history changed during refresh: " + table);
}

export function readManualPaymentRequests(db) {
  // Both request tables contain manual transfers. The older table name
  // and the checkout route do not identify the wallet that sent the funds.
  return readAll(db, "manual_payment_admin_requests", "*");
}

export function readManualGrants(db) {
  return readAll(db, "credit_logs", "id,user_id,amount,created_at,request_id:metadata->>payment_request_id",
    ["Top-Up via GCash", "Top-Up via manual payment"]);
}

// Grants supply timing only. Revenue and customer counts always come from
// approved manual requests. Never turn a standalone grant into another sale.
export function attachGrantDates(requests, grants) {
  const linked = new Map();
  const legacy = new Map();
  function group(user, credits) {
    const key = user + "/" + credits;
    if (!legacy.has(key)) legacy.set(key, { requests: [], grants: [] });
    return legacy.get(key);
  }
  for (const grant of grants) {
    if (grant.request_id) linked.set(grant.request_id, grant);
    else group(grant.user_id, grant.amount).grants.push(grant);
  }

  const dates = new Map();
  for (const request of requests) {
    if (!countsAsManualRevenue(request.status)) continue;
    const grant = linked.get(request.id);
    if (grant && grant.user_id === request.user_id && grant.amount === request.credits &&
        Date.parse(grant.created_at) >= Date.parse(request.created_at)) {
      dates.set(request.id, { credited_at: grant.created_at, date_source: "linked" });
    } else if (!grant && request.credits) {
      group(request.user_id, request.credits).requests.push(request);
    }
  }

  // Older grants have no request ID. Accept only a one-to-one sequence for
  // the same account and credit quantity, with no overlapping requests.
  const byTime = (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at);
  for (const { requests: sales, grants: logs } of legacy.values()) {
    if (!sales.length || sales.length !== logs.length) continue;
    sales.sort(byTime);
    logs.sort(byTime);
    const matched = sales.every((sale, i) => {
      const delay = byTime(logs[i], sale);
      return delay >= 0 && delay < 86_400_000 && (!sales[i + 1] || byTime(logs[i], sales[i + 1]) < 0);
    });
    if (matched) sales.forEach((sale, i) => {
      dates.set(sale.id, { credited_at: logs[i].created_at, date_source: "matched" });
    });
  }
  return requests.map(request => ({ ...request, ...dates.get(request.id) }));
}

export function manualRevenueDate(request) {
  return request.paid_at ?? request.credited_at ?? request.created_at;
}

export function summarizeManualPayments(requests, asOf = new Date()) {
  const today = dayKey(asOf);
  const month = today.slice(0, 7);
  // Match the tracker’s Wednesday–Tuesday payout week using Manila payment
  // dates. UTC arithmetic here only shifts calendar days, not payment timestamps.
  const payoutWeekday = 3; // Wednesday
  const start = new Date(today + "T00:00:00Z");
  const daysSincePayout = (start.getUTCDay() - payoutWeekday + 7) % 7;
  start.setUTCDate(start.getUTCDate() - daysSincePayout);
  const weekStart = start.toISOString().slice(0, 10);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 6);
  const weekEnd = end.toISOString().slice(0, 10);
  const bucket = () => ({ centavos: 0, payments: 0, users: new Set() });
  const periods = { today: bucket(), week: bucket(), month: bucket(), overall: bucket() };

  for (const request of requests) {
    if (!countsAsManualRevenue(request.status)) continue;
    const { amount, user_id } = request;
    if (!Number.isSafeInteger(amount) || amount <= 0 || !user_id) {
      throw new Error("Incomplete approved manual payment");
    }
    const day = dayKey(manualRevenueDate(request));
    if (day > today) continue;
    const targets = [periods.overall];
    if (day.slice(0, 7) === month) targets.push(periods.month);
    if (day >= weekStart && day <= today) targets.push(periods.week);
    if (day === today) targets.push(periods.today);
    for (const target of targets) {
      target.centavos += amount;
      target.payments++;
      target.users.add(user_id);
    }
  }

  const result = { periods: {}, asOf: asOf.toISOString(), todayDate: today, weekStart, weekEnd };
  for (const [key, period] of Object.entries(periods)) {
    result[key] = period.centavos / 100;
    result.periods[key] = { payments: period.payments, customers: period.users.size };
  }
  return result;
}

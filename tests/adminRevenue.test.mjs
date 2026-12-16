import test from "node:test";
import assert from "node:assert/strict";
import { attachGrantDates, readManualPaymentRequests, summarizeManualPayments } from "../src/lib/adminRevenue.mjs";

test("manual revenue counts approved receipts by Manila date when no grant time is available", () => {
  const previousMonth = "2026-11-30T15:59:59Z";
  const midnight = "2026-11-30T16:00:00Z";
  const manual = { user_id: "one", created_at: midnight, status: "approved", amount: 7900 };
  const now = new Date("2026-12-02T01:00:00Z");
  const result = summarizeManualPayments([
    manual,
    { ...manual, created_at: previousMonth },
    { ...manual, created_at: now, amount: 19901 },
    { ...manual, user_id: "two", created_at: now, amount: 7999 },
    { ...manual, status: "already_paid" },
    { ...manual, status: "pending" },
    { ...manual, status: "paid", currency: "USD" },
  ], now);

  assert.deepEqual(result.periods.today, { payments: 2, customers: 2 });
  assert.deepEqual(result.periods.month, { payments: 3, customers: 2 });
  assert.deepEqual(result.periods.overall, { payments: 4, customers: 2 });
  assert.equal(result.today, 279);
  assert.equal(result.month, 358);
  assert.equal(result.overall, 437);
  assert.throws(() => summarizeManualPayments([{ ...manual, amount: null }]), /Incomplete/);
});

test("both manual sources contribute to the same periods without counting a returning customer twice", () => {
  const base = { status: "approved", user_id: "one", created_at: "2026-12-09T10:00:00+08:00" };
  const report = summarizeManualPayments([
    { ...base, id: "a", provider: "legacy", amount: 39900 },
    { ...base, id: "b", provider: "gotyme", amount: 7900 },
    { ...base, id: "c", provider: "gotyme", amount: 39900, status: "already_paid" },
    { ...base, id: "d", provider: "legacy", amount: 18900, status: "pending" },
  ], new Date("2026-12-09T12:00:00+08:00"));
  for (const period of ["today", "week", "month", "overall"]) {
    assert.equal(report[period], 478);
    assert.deepEqual(report.periods[period], { payments: 2, customers: 1 });
  }
});

test("the payout week spans Wednesday through Tuesday in Manila, even across years", () => {
  const sale = { user_id: "a", status: "approved", amount: 7999 };
  const rows = [
    { ...sale, created_at: "2026-12-29T15:59:59Z" },
    { ...sale, created_at: "2026-12-29T16:00:00Z" },
    { ...sale, created_at: "2026-12-31T16:00:00Z" },
    { ...sale, created_at: "2027-01-02T03:00:00Z", status: "pending" },
    { ...sale, created_at: "2027-01-05T15:59:59Z", user_id: "b" },
  ];
  const tuesday = summarizeManualPayments(rows, new Date("2027-01-05T15:59:59Z"));
  assert.equal(tuesday.weekStart, "2026-12-30");
  assert.equal(tuesday.weekEnd, "2027-01-05");
  assert.equal(tuesday.week, 239.97);
  assert.equal(tuesday.month, 159.98);
  assert.deepEqual(tuesday.periods.week, { payments: 3, customers: 2 });
  const wednesday = summarizeManualPayments(rows, new Date("2027-01-05T16:00:00Z"));
  assert.equal(wednesday.weekStart, "2027-01-06");
  assert.equal(wednesday.weekEnd, "2027-01-12");
  assert.equal(wednesday.week, 0);
  assert.deepEqual(wednesday.periods.week, { payments: 0, customers: 0 });
  assert.equal(wednesday.month, tuesday.month);
  assert.equal(wednesday.overall, tuesday.overall);
});

test("the December payout cycle keeps Monday and Tuesday in the prior Wednesday's week", () => {
  const rows = ["2026-12-14", "2026-12-15", "2026-12-16"].map(date => ({
    user_id: "a", status: "approved", amount: 10000, created_at: date + "T00:00:00+08:00",
  }));
  const result = summarizeManualPayments(rows, new Date("2026-12-16T00:00:00+08:00"));
  assert.equal(result.weekStart, "2026-12-16");
  assert.equal(result.weekEnd, "2026-12-22");
  assert.equal(result.week, 100);
  assert.equal(result.month, 300);
  assert.deepEqual(result.periods.week, { payments: 1, customers: 1 });
});

test("manual credits posted after midnight use the grant day and Wednesday cycle only once", () => {
  const request = { id: "r", status: "approved", user_id: "u", credits: 60, amount: 18900, created_at: "2026-12-15T15:58:00Z" };
  const grant = { request_id: "r", user_id: "u", amount: 60, created_at: "2026-12-15T16:01:00Z" };
  const rows = attachGrantDates([request, { ...request, status: "already_paid", id: "note" }], [
    grant, { ...grant, request_id: "unrelated" },
  ]);
  assert.equal(rows[0].date_source, "linked");
  assert.equal(summarizeManualPayments(rows, new Date("2026-12-15T15:59:59Z")).overall, 0);
  const result = summarizeManualPayments(rows, new Date("2026-12-16T00:00:00Z"));
  assert.equal(result.today, 189);
  assert.equal(result.week, 189);
  assert.deepEqual(result.periods.week, { payments: 1, customers: 1 });
  assert.equal(result.overall, 189);
});

test("legacy grant dates require a single matching sequence and never add new revenue", () => {
  const request = { id: "old", status: "approved", user_id: "u", credits: 60, amount: 18900, created_at: "2026-12-15T15:58:00Z" };
  const grant = { user_id: "u", amount: 60, created_at: "2026-12-15T16:01:00Z" };
  const now = new Date("2026-12-16T01:00:00Z");
  const matched = attachGrantDates([request], [grant]);
  assert.equal(matched[0].date_source, "matched");
  assert.equal(summarizeManualPayments(matched, now).week, 189);
  for (const logs of [[], [grant, grant], [{ ...grant, user_id: "other" }], [{ ...grant, request_id: "other" }],
    [{ ...grant, created_at: "2026-12-14T01:01:00Z" }], [{ ...grant, amount: 40 }]]) {
    const rows = attachGrantDates([request], logs);
    assert.equal(rows[0].credited_at, undefined);
    assert.equal(summarizeManualPayments(rows, now).week, 0);
    assert.equal(summarizeManualPayments(rows, now).overall, 189);
  }
});

test("an empty day has zero sales and customers", () => {
  const result = summarizeManualPayments([]);
  assert.equal(result.today, 0);
  assert.deepEqual(result.periods.today, { payments: 0, customers: 0 });
});

test("the manual history longer than the server cap is complete, or fails on a missing page", async () => {
  const rows = Array.from({ length: 1547 }, (_, index) => ({ id: index + 1, status: "approved" }));
  let fail = false;
  const db = {
    from(table) {
      assert.equal(table, "manual_payment_admin_requests");
      let start = 0;
      return {
        select() { return this; },
        order(column) { assert.equal(column, "id"); return this; },
        limit() { return this; },
        gt(column, id) { assert.equal(column, "id"); start = id; return this; },
        then(resolve) {
          if (fail && start > 0) return resolve({ error: new Error("network unavailable") });
          resolve({ data: rows.slice(start, start + 500), count: rows.length - start });
        },
      };
    },
  };
  assert.deepEqual(await readManualPaymentRequests(db), rows);
  fail = true;
  await assert.rejects(readManualPaymentRequests(db), /network unavailable/);
});

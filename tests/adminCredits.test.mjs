import test from "node:test";
import assert from "node:assert/strict";
import { applyBalances, creditChange, rankBalances, readBalances } from "../src/lib/adminCredits.mjs";

test("deductions, refunds, new accounts, exhausted balances and deletions update rank and total", () => {
  const before = applyBalances(null, [{ id: "a", credits: 20 }, { id: "b", credits: 15 }]);
  const update = (id, credits) => creditChange({ eventType: "UPDATE", new: { id, credits, history: "unused" } });
  const deducted = applyBalances(before, [update("a", 8), update("a", 8)]);
  assert.deepEqual(rankBalances(deducted), {
    accounts: [{ id: "b", credits: 15 }, { id: "a", credits: 8 }], total: 23,
  });
  const refunded = applyBalances(deducted, [update("a", 20), update("b", 0)]);
  assert.equal(rankBalances(refunded).total, 20);
  assert.equal(refunded.has("b"), false);
  const changed = applyBalances(refunded, [
    creditChange({ eventType: "INSERT", new: { id: "c", credits: 10 } }),
    creditChange({ eventType: "DELETE", old: { id: "a" } }),
  ]);
  assert.deepEqual(rankBalances(changed), { accounts: [{ id: "c", credits: 10 }], total: 10 });
  assert.equal(creditChange({ eventType: "UPDATE", new: { id: "x" } }), null);
  assert.equal(before.get("a"), 20);
});

test("a reconnect snapshot replaces missed changes and preserves events received during refresh", () => {
  const snapshot = [{ id: "b", credits: 20 }, { id: "a", credits: 20 }, { id: "c", credits: 30 }];
  const pending = [{ id: "c", credits: 0 }, { id: "d", credits: 10 }];
  const result = rankBalances(applyBalances(null, [...snapshot, ...pending]));
  assert.deepEqual(result.accounts.map(row => row.id), ["a", "b", "d"]);
  assert.equal(result.total, 50);
});

test("reads past the first 1,000 positive balances and rejects a partial result", async () => {
  const rows = Array.from({ length: 1072 }, (_, n) => ({ id: String(n + 1000), credits: 10 }));
  let fail = false;
  const db = { from(table) {
    assert.equal(table, "profiles");
    let data = rows;
    return {
      select(fields) { assert.equal(fields, "id,credits"); return this; },
      gt(key, value) { data = data.filter(row => row[key] > value); return this; },
      order(key) { assert.equal(key, "id"); return this; },
      limit() { return this; },
      then(resolve) {
        if (fail && data.length < rows.length) return resolve({ error: new Error("offline") });
        resolve({ data: data.slice(0, 500), count: data.length });
      },
    };
  } };
  const all = await readBalances(db);
  assert.deepEqual(all, rows);
  assert.equal(rankBalances(applyBalances(null, all)).total, 10720);
  fail = true;
  await assert.rejects(readBalances(db), /offline/);
});

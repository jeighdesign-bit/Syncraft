import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import ts from "typescript";
import { getCreditPlan } from "../src/lib/paymentPlans.js";
import { MANUAL_PAYMENT_HISTORY_STATUSES } from "../src/lib/paymentApprovalRules.mjs";

const [submitRouteSource, paymongoRouteSource] = await Promise.all([
  readFile(new URL("../src/app/api/payments/gcash/submit/route.js", import.meta.url), "utf8"),
  readFile(new URL("../src/app/api/payments/paymongo/checkout/route.js", import.meta.url), "utf8"),
]);

test("the temporary switch enables the manual submit API in place of automatic QR checkout", async (t) => {
  const envKey = "NEXT_PUBLIC_TEMPORARY_BANK_QR_ENABLED";
  const original = process.env[envKey];
  t.after(() => {
    if (original === undefined) delete process.env[envKey];
    else process.env[envKey] = original;
  });

  delete process.env[envKey];
  const temporaryOn = await import("../src/lib/paymentMethods.mjs?temporary-on");
  assert.equal(temporaryOn.TEMPORARY_BANK_QR_ENABLED, true);
  process.env[envKey] = "false";
  const temporaryOff = await import("../src/lib/paymentMethods.mjs?temporary-off");
  assert.equal(temporaryOff.TEMPORARY_BANK_QR_ENABLED, false);

  assert.match(submitRouteSource, /if \(!TEMPORARY_BANK_QR_ENABLED\)/);
  assert.match(submitRouteSource, /status: 410/);
  assert.match(paymongoRouteSource, /if \(TEMPORARY_BANK_QR_ENABLED\)/);
});

test("manual checkout uses the signed-in email and accepts receipts without a typed reference", async () => {
  const receipt = "https://storage.example.com/storage/v1/object/public/payment_proofs/proof_customer_123.png";
  const records = [];
  const comparisons = [];
  let alreadyReviewed = false;
  const route = { exports: {} };
  const adminSupabase = {
    auth: { getUser: async () => ({ data: { user: { id: "customer", email: "customer@example.com" } } }) },
    from: () => {
      const filters = {};
      const query = {
        select: () => query, in: () => query, gte: () => query, limit: () => query,
        eq: (key, value) => { filters[key] = value; return query; },
        maybeSingle: async () => {
          if (filters.status === "pending") return { data: null };
          comparisons.push(filters);
          return { data: alreadyReviewed ? { id: "reviewed-payment" } : null };
        },
        insert: async (record) => { records.push(record); return {}; },
      };
      return query;
    },
  };
  const imports = {
    "next/server": { NextResponse: Response },
    "@/lib/supabase": { adminSupabase },
    "@/lib/paymentPlans": { getCreditPlan },
    "@/lib/paymentApprovalRules.mjs": { MANUAL_PAYMENT_HISTORY_STATUSES },
    "@/lib/paymentMethods.mjs": { TEMPORARY_BANK_QR_ENABLED: true },
    "@/lib/rateLimit": { enforceRateLimit: async () => ({ success: true }) },
  };
  const { outputText } = ts.transpileModule(submitRouteSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  vm.runInNewContext(outputText, {
    exports: route.exports, require: (name) => imports[name], URL, console,
    process: { env: { NEXT_PUBLIC_SUPABASE_URL: "https://storage.example.com" } },
  });

  const submit = (body) => route.exports.POST(new Request("https://syncraft.example.com/submit", {
    method: "POST",
    headers: { Authorization: "Bearer test-token" },
    body: JSON.stringify({ plan: "tingi", proofUrl: receipt, ...body }),
  }));
  assert.equal((await submit({ email: "another-account@example.com" })).status, 200);
  assert.equal(records[0].email, "customer@example.com");
  assert.equal(records[0].reference_number, "");
  assert.equal(records[0].proof_url, receipt);
  assert.equal(comparisons[0].proof_url, receipt);

  alreadyReviewed = true;
  assert.equal((await submit()).status, 409);
  assert.equal((await submit({ referenceNumber: " OLD123 " })).status, 409);
  assert.equal(comparisons[2].reference_number, "OLD123");
  assert.equal(records.length, 1);
});

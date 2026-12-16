import assert from "node:assert/strict";
import test from "node:test";
import { CREDIT_PLANS, getPolarCheckoutPricing } from "../src/lib/paymentPlans.js";
import { createPolarClient } from "../src/lib/polarClient.mjs";

for (const [server, host] of [
  ["production", "api.polar.sh"],
  ["sandbox", "sandbox-api.polar.sh"],
]) {
  test(`Polar ${server} sends versioned checkout requests with the plan price`, async (t) => {
    const requests = [];
    t.mock.method(globalThis, "fetch", async (request) => {
      requests.push(request);
      return Response.json({ detail: "Offline test" }, { status: 400 });
    });
    const client = createPolarClient({ accessToken: "test-only", server });
    const productId = "01234567-89ab-43cd-9ef0-123456789abc";
    for (const plan of [CREDIT_PLANS.basic, CREDIT_PLANS.pro]) {
      const checkout = getPolarCheckoutPricing(plan, productId);
      await assert.rejects(client.checkouts.create(checkout), { statusCode: 400 });
      assert.equal(requests.length, 1);
      const request = requests.shift();
      assert.equal(new URL(request.url).hostname, host);
      assert.equal(request.method, "POST");
      assert.equal(request.headers.get("Polar-Version"), "2026-10");
      assert.equal(request.headers.get("Authorization"), "Bearer test-only");
      const body = await request.json();
      assert.deepEqual(body.products, [productId]);
      assert.equal(body.prices[productId][0].price_amount, plan.polarAmount);
    }
  });
}

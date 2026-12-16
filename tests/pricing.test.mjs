import { creditAmountModule, plainText } from './helpers/creditAmount.mjs';
import test from "node:test";
import assert from "node:assert/strict";

import { CREDIT_COST } from "../src/lib/pricing.js";
import { CREDIT_PLANS } from "../src/lib/paymentPlans.js";
import { TEMPORARY_BANK_QR_ENABLED } from "../src/lib/paymentMethods.mjs";
import { EXTRACTION_RESOLUTIONS } from "../src/lib/extractionResolution.mjs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import vm from "node:vm";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

test("all extraction tools share the approved 12-credit 1K default", () => {
  assert.equal(CREDIT_COST.trace, 12);
  assert.equal(CREDIT_COST.universal, 12);
});

test("approved workspace action prices preserve extraction, upscale and Logo Studio pricing", () => {
  assert.deepEqual(CREDIT_COST, {
    trace: 12, universal: 12, removeBg: 2, separateArt: 16, upscale: 12, extend: 6, artworkEdit: 4,
    logoGenerate: 8, logoImageGenerate: 8, logoSketchGenerate: 8,
    logoVariations: 6, logoEdit: 8, logoRemoveBg: 2, logoVectorize: 2,
  });
});

async function loadPricingComponent(name) {
  const source = await readFile(new URL(`../src/app/components/${name}.js`, import.meta.url), "utf8");
  const code = ts.transpileModule(source, { fileName: `${name}.jsx`, compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, esModuleInterop: true,
  } }).outputText;
  const require = createRequire(import.meta.url);
  const module = { exports: {} };
  const dependencies = {
    '@/components/CreditAmount': creditAmountModule,
    "@/lib/pricing": { CREDIT_COST }, "@/lib/paymentPlans": { CREDIT_PLANS },
    "@/lib/paymentMethods.mjs": { TEMPORARY_BANK_QR_ENABLED },
    "@/lib/extractionResolution.mjs": { EXTRACTION_RESOLUTIONS },
    "@/components/CurrencyToggle": { __esModule: true, default: () => null },
    "./SectionBadge": { __esModule: true, default: ({ children }) => React.createElement("span", null, children) },
    [`./${name}.module.css`]: { __esModule: true, default: {} },
  };
  if (name === "OnboardingModal") dependencies["./WorkspaceIntroDialog"] = await loadPricingComponent("WorkspaceIntroDialog");
  vm.runInNewContext(code, { module, exports: module.exports,
    require: name => Object.hasOwn(dependencies, name) ? dependencies[name] : require(name),
  });
  return module.exports;
}

async function renderPricingComponent(name, props = {}) {
  const component = await loadPricingComponent(name);
  return renderToStaticMarkup(React.createElement(component.default, props));
}

test("homepage and compact Pricing show six-credit variations with accurate package allowances", async () => {
  for (const compact of [false, true]) {
    const html = await renderPricingComponent("PricingSection", { compact });
    const text = plainText(html);
    assert.ok(text.includes("Credits per output"));
    assert.ok(text.includes("New logo8 credits"));
    assert.ok(text.includes("Logo variation6 credits"));
    assert.ok(text.includes("1K extraction12 credits"));
    assert.ok(text.includes("Tingi (" + CREDIT_PLANS.tingi.price + ") only accepts local QR payments in PHP"));
    assert.ok(text.includes("USD prices are set separately"));
    for (const plan of Object.values(CREDIT_PLANS)) {
      assert.ok(html.includes(`<strong>${Math.floor(plan.credits / 6)} logo variations</strong>`));
      assert.ok(html.includes(`<strong>${Math.floor(plan.credits / 8)} logos</strong>`));
    }
  }
});

test("the credit FAQ distinguishes six-credit variations from eight-credit creation and AI edit", async () => {
  const html = await renderPricingComponent("FAQSection");
  assert.match(plainText(html), /creation or AI edit costs 8 credits per output; variations cost 6 credits per output/);
  assert.match(plainText(html), /12 credits at 1K, 16 credits at 2K, 24 credits at 4K/);
});

test("onboarding keeps plan prices and only announces a confirmed welcome grant", async () => {
  for (const props of [{ show: true }, { show: true, welcomeCredits: 0 }, { show: true, welcomeCredits: 12 }]) {
    const html = await renderPricingComponent("OnboardingModal", props);
    const text = plainText(html);
    assert.match(html, /<dialog /);
    assert.equal((html.match(/<img [^>]*solar\//g) ?? []).length, 6);
    assert.match(text, /Welcome to Syncraft/);
    assert.match(text, /Start creating now/);
    assert.ok(text.includes(CREDIT_PLANS.tingi.price));
    if (props.welcomeCredits) assert.match(text, /12 free credits added/i);
    else assert.doesNotMatch(text, /free credits|welcome credits|added to your account|12\s*credits/i);
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { workspaceIntro, dismissWorkspaceIntro } from "../src/lib/workspaceIntro.mjs";

const now = Date.parse("2026-12-15T12:00:00Z");
const first = { id: "new", created_at: "2026-12-15T11:59:58Z", last_sign_in_at: "2026-12-15T11:59:59Z" };
const existing = { ...first, id: "existing", created_at: "2026-06-01T00:00:00Z" };

function browser(search = "") {
  const values = new Map();
  return {
    location: { search },
    localStorage: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    },
  };
}

test("new users get only the welcome, including after refresh and a later login", () => {
  for (const credits of [0, 12]) {
    const tab = browser();
    tab.localStorage.setItem("onboarding_seen", "1");
    const intro = workspaceIntro(first, credits, tab, now);
    assert.equal(intro.kind, "welcome");
    dismissWorkspaceIntro(intro, tab);
    assert.equal(workspaceIntro(first, credits, tab, now), null);
    assert.equal(workspaceIntro(first, 0, tab, now + 120_000), null);
    const returning = { ...first, last_sign_in_at: "2026-12-16T00:00:00Z" };
    assert.equal(workspaceIntro(returning, 0, tab, now + 86_400_000), null);
    assert.equal(workspaceIntro(existing, 0, tab, now).kind, "separate-art");
  }
});

test("a delayed first login or a verified welcome grant still selects onboarding", () => {
  const tab = browser();
  assert.equal(workspaceIntro(first, 0, tab, now + 120_000).kind, "welcome");
  assert.equal(workspaceIntro({ ...existing, email_confirmed_at: first.created_at }, 0, tab, now).kind, "welcome");
  assert.equal(workspaceIntro(existing, 12, tab, now).kind, "welcome");
});

test("existing accounts get the Separate Art announcement once", () => {
  const tab = browser();
  const intro = workspaceIntro(existing, 0, tab, now);
  assert.equal(intro.kind, "separate-art");
  dismissWorkspaceIntro(intro, tab);
  assert.equal(workspaceIntro(existing, 0, tab, now), null);
});

test("closing the preview never queues an announcement or changes real account preferences", () => {
  const tab = browser("?from=onboarding-preview");
  assert.equal(workspaceIntro(existing, 0, tab, now), null);
  assert.equal(workspaceIntro(first, 12, tab, now), null);
  tab.location.search = "";
  assert.equal(workspaceIntro(existing, 0, tab, now).kind, "separate-art");
});

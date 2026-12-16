export function workspaceIntro(user, welcomeCredits, browser, now = Date.now()) {
  const created = Date.parse(user.created_at);
  const confirmed = Date.parse(user.email_confirmed_at);
  const signedIn = Date.parse(user.last_sign_in_at);
  // Match the auth callback's signup window, including delayed verification.
  const firstLogin = [created, confirmed].some(time => Math.abs(signedIn - time) <= 10_000);
  const newUser = welcomeCredits > 0 || firstLogin || (now >= created && now - created < 60_000);
  const welcomeKey = `syncraft:onboarding:intro:${user.id}`;
  const announcementKey = `syncraft:announcement:separate-art:solar:${user.id}`;

  const params = new URLSearchParams(browser.location.search);
  if (params.has("topup") || params.has("community") || params.get("from") === "onboarding-preview") return null;

  try {
    const storage = browser.localStorage;
    if (newUser) {
      if (storage.getItem(welcomeKey) || storage.getItem(`syncraft:onboarding:welcome-credits:${user.id}`)) return null;
    } else if (storage.getItem(announcementKey)) return null;
  } catch {
    // Storage can be unavailable in private browsing.
  }
  return newUser
    ? { userId: user.id, kind: "welcome", key: welcomeKey, announcementKey }
    : { userId: user.id, kind: "separate-art", key: announcementKey };
}

export function dismissWorkspaceIntro(intro, browser) {
  try {
    // New users skip this specific announcement even after another sign-in.
    if (intro.kind === "welcome") browser.localStorage.setItem(intro.announcementKey, "1");
    browser.localStorage.setItem(intro.key, "1");
  } catch {
    // The caller still closes the dialog for this visit.
  }
}

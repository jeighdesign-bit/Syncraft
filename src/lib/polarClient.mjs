import { HTTPClient, Polar } from "@polar-sh/sdk";

export function createPolarClient({ accessToken, server }) {
  // Keep checkout on the tested API contract when Polar changes its default.
  const httpClient = new HTTPClient();
  httpClient.addHook("beforeRequest", (request) => {
    request.headers.set("Polar-Version", "2026-10");
  });
  return new Polar({ accessToken, server, httpClient });
}

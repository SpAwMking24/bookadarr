import { expect, test } from "../fixtures";

// The offline worker would answer API calls before these mocks do.
test.use({ serviceWorkers: "block" });

const episode = {
  id: "e1",
  title: "Tides",
  description: null,
  artwork_url: null,
  duration: 1200,
  published_at: "2026-12-20T08:00:00Z",
  podcast_id: "p1",
  podcast_title: "Harbour Notes",
  seconds: 0,
  fraction: 0,
};

test("an episode saved on this device is listed offline and keeps its tick", async ({
  page,
  context,
}) => {
  const sent: unknown[] = [];
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/requests")
      return route.fulfill({ json: { items: [], total: 0 } });
    return route.fulfill({
      json:
        path === "/api/auth/me"
          ? {
              user: {
                id: "reader",
                role: "viewer",
                display_name: "Reader",
                onboarding_status: "complete",
                permissions: [],
              },
              csrf_token: "test",
            }
          : path === "/api/setup/onboarding"
            ? { status: "completed" }
            : [],
    });
  });
  await page.route("**/api/podcasts", (route) =>
    route.fulfill({ json: { following: [], started: [], fresh: [episode] } }),
  );
  await page.route("**/api/podcasts/episodes/e1", (route) =>
    route.fulfill({
      json: {
        asset_id: "podcast:e1",
        work_id: null,
        title: "Tides",
        authors: ["Harbour Notes"],
        cover_url: null,
        tracks: [],
        progress: null,
      },
    }),
  );
  await page.route("**/api/podcasts/episodes/e1/audio", (route) =>
    route.fulfill({ contentType: "audio/mpeg", body: "sound" }),
  );
  await page.route("**/api/podcasts/episodes/e1/progress", (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 204 });
  });
  await page.goto("/podcasts");
  await page.getByRole("button", { name: "Save offline: Tides" }).click();
  await expect(
    page.getByRole("heading", { name: "On this device" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "New episodes" })).toHaveCount(
    0,
  );

  await context.setOffline(true);
  await page.route("**/progress", (route) => route.abort());
  await page.getByRole("button", { name: "Mark as played: Tides" }).click();
  await expect(
    page.getByRole("button", { name: "Mark as not played: Tides" }),
  ).toBeVisible();
  expect(sent).toEqual([]);
  await page.unroute("**/progress");
  await context.setOffline(false);
  await expect.poll(() => sent).toEqual([{ seconds: 0, fraction: 1 }]);

  await page
    .getByRole("button", { name: "Remove from this device: Tides" })
    .click();
  await expect(
    page.getByRole("button", { name: "Save offline: Tides" }),
  ).toBeVisible();
});

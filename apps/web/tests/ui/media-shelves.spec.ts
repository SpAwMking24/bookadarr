import { expect, test } from "../fixtures";

test.use({ serviceWorkers: "block", reducedMotion: "reduce" });

test("Library searches owned media and Discover searches the catalogue", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const lookups: string[] = [];
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (/magazines\/(archive|discovery|search)|podcasts\/search/.test(path))
      lookups.push(path);
    const data: Record<string, unknown> = {
      "/api/auth/me": {
        user: {
          id: "reader",
          role: "viewer",
          display_name: "Reader",
          onboarding_status: "complete",
          permissions: [],
        },
        csrf_token: "test",
      },
      "/api/setup/onboarding": { status: "completed" },
      "/api/requests": { items: [], total: 0 },
      "/api/library/books": { items: [], total: 0 },
      "/api/magazines": [
        { id: "a", publication: "Airgun World", title: "1986-08" },
        { id: "b", publication: "Airgun World", title: "1986-09" },
      ],
      "/api/magazines/categories": { Sport: ["Airgun World"] },
      "/api/magazines/classification": {},
      "/api/podcasts": {
        following: [{ id: "1", title: "Harbour Notes", author: "Sam" }],
        started: [],
        fresh: [],
      },
      "/api/podcasts/search": [
        { title: "Ocean Tides", feed_url: "https://example.org/feed" },
      ],
      "/api/podcasts/discover": { categories: [], popular: [], suggested: [] },
    };
    return route.fulfill({ json: data[path] ?? [] });
  });
  await page.goto("/library?view=magazines");
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  const shelves = page.getByRole("navigation", { name: "Library shelves" });
  await expect(shelves.getByRole("link")).toHaveText([
    "All books",
    "Ebooks",
    "Audiobooks",
    "Magazines",
    "Podcasts",
    "Authors",
    "Series",
  ]);
  await expect(
    nav.getByRole("link", { name: /magazines|podcasts/i }),
  ).toHaveCount(0);
  await expect(nav.locator('a[aria-current="page"]')).toHaveAttribute(
    "href",
    "/library",
  );
  for (const [label, medium] of [
    ["Ebooks", "ebook"],
    ["Audiobooks", "audio"],
    ["All books", "any"],
  ]) {
    const loaded = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return (
        url.pathname === "/api/library/books" &&
        url.searchParams.get("medium") === medium
      );
    });
    const tab = shelves.getByRole("link", { name: label, exact: true });
    await tab.click();
    await loaded;
    await expect(tab).toHaveAttribute("aria-current", "page");
  }
  await shelves.getByRole("link", { name: "Magazines" }).click();
  const field = page.getByLabel("Search saved magazines and issues");
  await field.fill("1986-08");
  await field.press("Enter");
  await expect(
    page.getByRole("link", { name: "Read Airgun World" }),
  ).toHaveAttribute("href", "/read/magazine/a");
  await expect(page.locator("article")).not.toContainText("1986-09");
  await page.screenshot({ path: info.outputPath("shelves.png") });
  await shelves.getByRole("link", { name: "Podcasts" }).click();
  await expect(page.getByText("Harbour Notes")).toBeVisible();
  await page.getByLabel("Search your podcasts and episodes").fill("Tides");
  await expect(page.getByText("Harbour Notes")).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "search Discover" }),
  ).toBeVisible();
  expect(lookups).toEqual([]);
  await page.getByRole("link", { name: "search Discover" }).click();
  await expect(page.getByText("Ocean Tides")).toBeVisible();
  await expect(nav.locator('a[aria-current="page"]')).toHaveAttribute(
    "href",
    "/discover",
  );
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(page.getByText("Popular podcasts")).toBeVisible();
  await page
    .getByRole("navigation", { name: "Discover navigation" })
    .getByRole("link", { name: "Magazines" })
    .click();
  await expect(page.getByLabel("Search magazines and issues")).toBeVisible();
  await expect(page.getByRole("button", { name: "Missing" })).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375);
});

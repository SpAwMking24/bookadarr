import { test } from "../fixtures";

// Regenerates the README screenshots from demo data. Run with:
//   DOCS_SHOTS=1 npx playwright test -c playwright.ui.config.ts tests/ui/docs-screenshots.spec.ts
// Output goes to docs/images. Skipped in normal runs.
test.skip(!process.env.DOCS_SHOTS, "documentation screenshots only");

const palette = [
  ["#3b2f2f", "#d9a441"],
  ["#1f3a4d", "#e8d9b5"],
  ["#4a2c3d", "#f0c987"],
  ["#2d4a3e", "#f2e6c9"],
  ["#4d3a1f", "#f5d58a"],
  ["#2b2f4d", "#e6c47a"],
  ["#4d2b2b", "#f3dfb6"],
  ["#2f4d4a", "#f0d99c"],
];
const books = [
  ["The Long Tide", "Mara Ellison"],
  ["Salt and Iron", "Tomas Reyes"],
  ["Lantern Hill", "Ada Whitcombe"],
  ["The Quiet Orbit", "J. R. Okafor"],
  ["Winter Cartography", "Elin Strand"],
  ["Harbour Lights", "Mara Ellison"],
  ["A Map of Embers", "Priya Nair"],
  ["The Glass Orchard", "Tomas Reyes"],
  ["Northbound", "Ada Whitcombe"],
  ["Paper Kingdoms", "Elin Strand"],
  ["Ninth Meridian", "J. R. Okafor"],
  ["The Last Archivist", "Priya Nair"],
  ["Fathom", "Mara Ellison"],
  ["Cedar and Smoke", "Tomas Reyes"],
  ["Small Hours", "Ada Whitcombe"],
  ["The Understory", "Elin Strand"],
];

function coverSvg(index: number) {
  const [bg, fg] = palette[index % palette.length];
  const [title, author] = books[index % books.length];
  const words = title.split(" ");
  const mid = Math.ceil(words.length / 2);
  const lines = [words.slice(0, mid).join(" "), words.slice(mid).join(" ")]
    .filter(Boolean)
    .map(
      (line, i) =>
        `<text x="100" y="${120 + i * 30}" text-anchor="middle" font-family="Georgia,serif" font-size="24" font-weight="700" fill="${fg}">${line}</text>`,
    )
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300" fill="${bg}"/><rect x="12" y="12" width="176" height="276" fill="none" stroke="${fg}" stroke-opacity=".5"/>${lines}<text x="100" y="262" text-anchor="middle" font-family="Georgia,serif" font-size="13" letter-spacing="2" fill="${fg}" fill-opacity=".85">${author.toUpperCase()}</text></svg>`;
}

test("documentation screenshots", async ({ page }) => {
  test.setTimeout(120_000);
  const libraryId = "11111111-1111-4111-8111-111111111111";
  const works = books.map(([title, author], i) => ({
    id: `book-${i}`,
    title,
    authors: [author],
    library_id: libraryId,
    cover_url: `/demo-cover/${i}.svg`,
    availability: { owned: true, ebook: i % 3 !== 0, audio: i % 2 === 0, stale: false },
  }));
  await page.route("**/demo-cover/*.svg", (route) => {
    const index = Number(route.request().url().match(/(\d+)\.svg/)![1]);
    return route.fulfill({ contentType: "image/svg+xml", body: coverSvg(index) });
  });
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let data: unknown = { items: [], total: 0 };
    if (path === "/api/auth/me")
      data = {
        authenticated: true,
        user: {
          id: "reader",
          username: "reader",
          display_name: "Reader",
          role: "admin",
          access_label: "Admin",
          onboarding_status: "completed",
          permissions: [],
        },
        permissions: {},
        csrf_token: "test",
      };
    else if (path === "/api/setup/onboarding") data = { status: "completed" };
    else if (path === "/api/library/libraries")
      data = [{ id: libraryId, name: "My books" }];
    else if (path === "/api/library/books")
      data = { items: works, total: works.length, offset: 0, limit: 40 };
    else if (path.includes("/acquisition/preferences/"))
      data = { effective: { desired_media: "both" } };
    else if (path === "/api/metadata/account")
      data = {
        configured: true,
        enabled: true,
        status: "connected",
        last_error: null,
        last_success_at: new Date().toISOString(),
      };
    else if (path === "/api/reading-accounts/subscriptions") data = [];
    else if (path === "/api/reading-accounts/hardcover-shelves")
      data = [
        { external_id: "1", name: "Want to Read", count: 42 },
        { external_id: "2", name: "Currently Reading", count: 3 },
        { external_id: "3", name: "Read", count: 118 },
        { external_id: "4", name: "Paused", count: 2 },
        { external_id: "5", name: "Did Not Finish", count: 5 },
      ];
    else if (path === "/api/metadata/hardcover-lists")
      data = { items: [], next_cursor: null };
    return route.fulfill({ json: data });
  });

  const out = "../../docs/images/";
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.goto("/library");
  await page.waitForSelector(".book-card");
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${out}library.png` });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/library");
  await page.waitForSelector(".book-card");
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${out}library-mobile.png` });

  await page.setViewportSize({ width: 1360, height: 900 });
  await page.goto("/settings#reading");
  await page.waitForTimeout(800);
  await page
    .getByRole("region", { name: "Hardcover connection" })
    .locator(".reading-connection > summary")
    .click();
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${out}reading-accounts.png` });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/settings#reading");
  await page.waitForTimeout(800);
  await page
    .getByRole("region", { name: "Hardcover connection" })
    .locator(".reading-connection > summary")
    .click();
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${out}reading-accounts-mobile.png` });
});

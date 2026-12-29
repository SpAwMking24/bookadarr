import { expect, test } from "../fixtures";

const work = {
  id: "work-1",
  title: "Shock Wave",
  authors: ["Clive Cussler"],
  versions: [],
  availability: { owned: false, ebook: false, audio: false, stale: false },
};
const profile = {
  id: null,
  generation: 0,
  name: "Balanced",
  preferences: { desired_media: "both", ebook_formats: [], audio_formats: [] },
};
const expires = new Date(Date.now() + 3_600_000).toISOString();
const item = (id: string, release: object) => ({
  id,
  current_connection: true,
  expires_at: expires,
  assessment: {
    identity: "corroborated",
    blocked: [],
    review: [],
    explanation: [],
  },
  release: {
    source_id: id,
    title: work.title,
    raw_title: work.title,
    authors: work.authors,
    medium: "audio",
    formats: ["mp3"],
    size_bytes: 241340252,
    ...release,
  },
});
const mam = {
  source: "mam",
  protocol: "torrent",
  narrators: ["Scott Brick"],
  seeders: 41,
  leechers: 2,
  snatches: 900,
  language: "en",
  category: "Audiobooks - Action/Adventure",
  uploaded_at: "2026-09-01",
  tags: ["Unabridged"],
  series: [{ name: "Dirk Pitt", position: "13" }],
  description: "Dirk Pitt investigates a plague in the Antarctic.",
  media_info: "General\nFormat: MPEG Audio\nDuration: 16 hours",
};

test("release details show only what the source supplied", async ({
  page,
}, testInfo) => {
  const items = [
    item("slskd-1", { source: "slskd", protocol: "soulseek" }),
    item("mam-1", mam),
  ];
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown = {};
    if (path === "/api/auth/me")
      data = {
        user: {
          id: "reader",
          role: "admin",
          username: "reader",
          display_name: "Reader",
        },
        csrf_token: "test",
      };
    else if (path === "/api/setup/onboarding") data = { status: "completed" };
    else if (path === "/api/acquisition/preferences/personal")
      data = { effective: profile.preferences };
    else if (path.includes("/quick-add/latest/"))
      data = {
        id: "add-1",
        status: "held",
        message:
          "Request added. No automatic release was found, so the download did not start.",
        request_id: "request-1",
        source_checks: [],
      };
    else if (path === "/api/catalog/works/work-1") data = work;
    else if (path === "/api/metadata/works/work-1")
      data = { sources: [], conflicts: [], fields: {}, versions: [] };
    else if (path.endsWith("/reader-match")) data = { book: null };
    else if (path === "/api/acquisition/profiles") data = [profile];
    else if (path.endsWith("/source-searches/latest"))
      data = {
        id: "search-1",
        work_id: work.id,
        request_id: null,
        query: work.title,
        medium: "all",
        offset: 0,
        status: "completed",
        stale_identity: false,
        expires_at: expires,
        profile,
        sources: [
          { key: "slskd", name: "Soulseek", state: "completed", count: 2 },
        ],
        items,
      };
    else if (path === "/api/sources/mam/releases/mam-1")
      data = items[1].release;
    else if (path.endsWith("/versions") || path === "/api/downloaders")
      data = [];
    else if (path.endsWith("/reader-details"))
      data = { authors: [], reviews: [] };
    else if (path === "/api/requests" || path === "/api/catalog/works")
      data = { items: [], total: 0 };
    else if (path.includes("/group"))
      data = { items: [], groups: [], members: [] };
    await route.fulfill({ json: data });
  });
  await page.goto("/books/work-1?tab=sources&releaseAll=1");
  const dialog = page.getByRole("dialog", { name: "Release details" });
  const rows = page.getByRole("button", { name: "File info for Shock Wave" });

  await expect(
    page.getByRole("region", { name: "Download progress" }),
  ).toContainText("Nothing downloaded");
  await page.screenshot({ path: testInfo.outputPath("book-page.png") });
  await rows.nth(0).click();
  await expect(dialog).toContainText("Shared files · Rank 1");
  await expect(dialog).toContainText("Peer online");
  await expect(dialog).not.toContainText("Not supplied");
  await expect(dialog.getByRole("tab")).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: "Download Shock Wave" }),
  ).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath("soulseek-desktop.png") });
  await page.keyboard.press("Escape");

  await rows.nth(1).click();
  await expect(dialog.getByRole("tab")).toHaveText([
    "Description",
    "Media info",
    "Details",
  ]);
  await page.screenshot({ path: testInfo.outputPath("mam-desktop.png") });
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 375, height: 800 });
  await rows.nth(1).click();
  await dialog.getByRole("tab", { name: "Details", exact: true }).click();
  await expect(dialog.locator(".release-facts")).toContainText(
    "Dirk Pitt · 13",
  );
  expect(
    await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("mam-mobile.png") });
});

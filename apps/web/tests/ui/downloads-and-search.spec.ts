import { expect, test } from "../fixtures";

// The offline worker would answer API calls before these mocks do.
test.use({ serviceWorkers: "block" });

const work = {
  id: "work-1",
  title: "Shock Wave",
  authors: ["Clive Cussler"],
  versions: [],
  availability: { owned: false, ebook: false, audio: false, stale: false },
};
const profile = { id: null, generation: 0, preferences: {} };

function common(path: string): unknown {
  if (path === "/api/requests/counts")
    return { active: 5, pending: 1, review: 0, downloading: 1 };
  if (path === "/api/auth/me")
    return {
      user: {
        id: "reader",
        role: "admin",
        username: "reader",
        display_name: "Reader",
        onboarding_status: "completed",
      },
      csrf_token: "test",
    };
  if (path === "/api/setup/onboarding") return { status: "completed" };
  if (path === "/api/catalog/works/work-1") return work;
  if (path === "/api/acquisition/profiles") return [profile];
  if (path === "/api/acquisition/preferences/personal")
    return { effective: {} };
  if (path === "/api/metadata/works/work-1")
    return {
      sources: [],
      conflicts: [],
      fields: {},
      versions: [],
      versions_total: 0,
    };
  if (path.endsWith("/reader-match")) return { book: null };
  if (path.endsWith("/reader-details")) return { authors: [], reviews: [] };
  if (path.endsWith("/versions")) return [];
  if (path.includes("/quick-add/latest/")) return null;
  return { items: [], total: 0, groups: [], members: [] };
}

test("small screens keep long titles and library review filters readable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.addInitScript(() => {
    sessionStorage.setItem("bookadarr:opened", "1");
    localStorage.setItem("dewarr:theme", "kindle");
  });
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const data =
      path === "/api/catalog/works/work-1"
        ? { ...work, title: "The Long Way to a Small, Angry Planet" }
        : path === "/api/library/review/summary"
          ? { total: 123, needs_matching: 94, read_issues: 29, reasons: [] }
          : common(path);
    return route.fulfill({ json: data });
  });
  await page.goto("/books/work-1");
  const heading = page.locator(".nn-book-title-row h1");
  await expect(heading).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  expect(
    await heading.evaluate(
      (el) =>
        el.scrollWidth <= el.clientWidth + 1 &&
        el.scrollHeight <= el.clientHeight + 1 &&
        parseFloat(getComputedStyle(el).fontSize) >= 15,
    ),
  ).toBeTruthy();
  await page.goto("/review");
  const tabs = page.getByRole("navigation", { name: "Review filter" });
  await expect(tabs).toContainText("123");
  expect(
    await tabs.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBeTruthy();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBeTruthy();
});

test("release search shows it is working and renews results after 25 minutes", async ({
  page,
}, testInfo) => {
  let searches = 0;
  let polls = 0;
  let saved: Record<string, unknown> | null = null;
  let source: Record<string, unknown> = {};
  const show = (state: string, status: string) => {
    source = {
      key: "mam",
      name: "MAM",
      state,
      count: 0,
      message: "",
      has_more: false,
      observed_at:
        state === "completed" ? new Date(Date.now()).toISOString() : null,
    };
    saved = { ...saved, status, sources: [source] };
  };
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    let data = common(path);
    if (path.includes("/quick-add/latest/"))
      data = {
        id: "add-1",
        work_id: work.id,
        status: "held",
        message: "No matching release was found",
        source_checks: [],
      };
    if (path.endsWith("/source-searches/latest")) {
      polls += 1;
      data = saved;
    } else if (path.endsWith("/source-searches")) {
      searches += 1;
      saved = {
        id: `search-${searches}`,
        work_id: work.id,
        request_id: null,
        query: "Shock Wave",
        medium: "all",
        offset: 0,
        stale_identity: false,
        profile,
        items: [],
        expires_at: new Date(Date.now() + 2 * 3600_000).toISOString(),
      };
      show("queued", "running");
      data = saved;
    }
    await route.fulfill({ json: data });
  });
  await page.clock.install();
  await page.goto("/books/work-1?tab=sources");
  await expect(page.getByText("Waiting to start…")).toBeVisible();
  show("running", "running");
  await page.clock.runFor(2000);
  await expect(page.getByText("Searching…")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("searching.png") });
  show("completed", "completed");
  await page.clock.runFor(2000);
  await expect(page.getByText("Search complete")).toBeVisible();
  await expect(page.getByText("0 results found")).toBeVisible();
  await expect(page.getByText("No releases found")).toBeVisible();
  await expect(
    page.getByText(/searches finished|different search|No matching download/),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add both" })).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("nothing-found.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "Retry" }).click();
  await expect.poll(() => searches).toBe(2);
  show("completed", "completed");
  await page.clock.runFor(2000);
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  const settled = polls;
  await page.clock.runFor(24 * 60_000);
  expect(searches).toBe(2);
  expect(polls).toBeLessThan(settled + 3);
  await page.clock.runFor(2 * 60_000);
  await expect.poll(() => searches).toBe(3);
  await expect(page.getByText("Waiting to start…")).toBeVisible();
});

test("downloads show one status column and a bar only while transferring", async ({
  page,
}, testInfo) => {
  const request = (id: string, title: string, targets: object[]) => ({
    id,
    work_id: id,
    work_title: title,
    authors: ["Clive Cussler"],
    can_open_book: true,
    can_withdraw: true,
    approval_status: "approved",
    created_at: "2026-12-24T10:00:00Z",
    reasons: [
      { id: `${id}-r`, active: true, kind: "manual", label: "Your request" },
    ],
    targets,
  });
  const live = {
    state: "wanted",
    attempt_id: "a",
    attempt_state: "downloading",
  };
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const data =
      path === "/api/requests"
        ? {
            items: [
              request("one", "Not Quite Dead Yet", [
                { slot: "ebook", state: "wanted", next_action: "search" },
                { slot: "audio", state: "wanted", next_action: "search" },
              ]),
              request("auto", "Shock Wave", [
                {
                  slot: "ebook",
                  state: "wanted",
                  next_action: "none",
                  selection_status: "queued",
                },
                {
                  slot: "audio",
                  state: "wanted",
                  next_action: "none",
                  selection_status: "running",
                },
              ]),
              request("two", "The Assassin", [
                { slot: "ebook", ...live, progress: null },
                {
                  slot: "audio",
                  ...live,
                  progress: 0.42,
                  download_speed: 2516582,
                  eta_seconds: 185,
                },
              ]),
              request("three", "Nighthawk", [
                {
                  slot: "audio",
                  ...live,
                  progress: 0.9992088201463128,
                  client_state: "stalledDL",
                  download_speed: 0,
                  eta_seconds: 8640000,
                },
              ]),
            ],
            total: 4,
            offset: 0,
            limit: 10,
          }
        : common(path);
    return route.fulfill({ json: data });
  });
  await page.goto("/requests");
  await expect(page.locator(".opening-logo")).toHaveCount(0);
  await expect(page.locator(".requests-page h1")).toHaveText("Downloads");
  await expect(page.locator(".requests-count")).toHaveText("4 requests");
  await expect(page.locator(".sidebar .nav-count")).toHaveText(
    "4 active requests",
  );
  const table = page.getByRole("table");
  await expect(table.getByRole("columnheader")).toHaveText([
    "Book",
    "Format",
    "Requested by",
    "Date added",
    "Status",
  ]);
  await expect(table.locator(".request-by").first()).toHaveText("You");
  await expect(table.locator(".request-added").first()).toHaveText(/24/);
  await expect(table.locator(".request-row-meta").first()).toHaveText(
    "Clive Cussler",
  );
  await expect(table.getByRole("progressbar")).toHaveCount(2);
  await expect(
    table.getByText("Stalled · 99.92%", { exact: true }),
  ).toBeVisible();
  await expect(table).not.toContainText("Downloading 100%");
  await expect(table).toContainText("Downloading 42% · 4m left");
  await expect(table.getByText("Downloading", { exact: true })).toHaveCount(1);
  await expect(table).not.toContainText("Wanted");
  await expect(
    table.getByRole("link", { name: "Manual selection · Audiobook" }),
  ).toBeVisible();
  const automatic = table.getByRole("rowgroup", { name: "Shock Wave request" });
  await expect(automatic.getByText("Queued", { exact: true })).toBeVisible();
  await expect(automatic.getByText("Searching", { exact: true })).toBeVisible();
  await expect(automatic.getByRole("link", { name: /Manual/ })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("desktop.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath("mobile.png") });
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 740 });
    if (width === 390) {
      await page.evaluate(() => {
        localStorage.setItem("dewarr:theme", "kindle");
        window.dispatchEvent(
          new StorageEvent("storage", { key: "dewarr:theme" }),
        );
      });
    }
    await automatic
      .getByRole("button", { name: "Cancel request" })
      .last()
      .click();
    const dialog = page.getByRole("dialog", { name: "Cancel request" });
    await expect(dialog).toContainText("Shock Wave");
    const keep = dialog.getByRole("button", { name: "Keep request" });
    const cancel = dialog.getByRole("button", { name: "Yes, cancel request" });
    const a = (await keep.boundingBox())!;
    const b = (await cancel.boundingBox())!;
    expect(
      width > 440 ? b.x - a.x - a.width : b.y - a.y - a.height,
    ).toBeGreaterThanOrEqual(10);
    expect(
      await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    await dialog.screenshot({
      path: testInfo.outputPath("cancel-" + width + ".png"),
    });
    await keep.click();
    await expect(dialog).toHaveCount(0);
  }
});

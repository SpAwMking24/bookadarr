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

test("calendar days show artwork, creator, format and open all releases", async ({
  page,
}, info) => {
  await page.addInitScript(() =>
    sessionStorage.setItem("bookadarr:opened", "1"),
  );
  await page.route("**/api/**", (r) => {
    const url = new URL(r.request().url());
    if (url.pathname !== "/api/releases/calendar")
      return r.fulfill({ json: common(url.pathname) });
    const month = url.searchParams.get("month");
    const items = [
      ["01", "audio", "The Wide Window", "Lemony Snicket"],
      ["04", "ebook", "There Is No Antimemetics Division", "qntm"],
      ["06", "podcast", "Diving deep", "Ocean Radio"],
      ["08", "ebook", "Blue Gold", "Clive Cussler"],
      ["08", "audio", "Blue Gold", "Clive Cussler"],
      ["08", "ebook", "Shock Wave", "Clive Cussler"],
      ["10", "ebook", "Missing cover", "An author with a very long name"],
    ].map(([day, medium, title, author], i) => ({
      medium,
      title,
      authors: [author],
      release_date: month + "-" + day,
      genres: [],
      basis: "unknown",
      provider: "local",
      external_id: String(i),
      cover_url: day === "10" ? null : "/assets/bookadarr.png",
      podcast_id: medium === "podcast" ? "show" : null,
    }));
    return r.fulfill({
      json: { month, genres: [], choices: [], items, undated: [] },
    });
  });
  await page.goto("/discover?view=calendar");
  const grid = page.locator(".release-month");
  for (const width of [1440, 960, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(grid.getByText("qntm")).toBeVisible();
    await expect(grid.getByText("Ocean Radio")).toBeVisible();
    await expect(
      grid.locator(".calendar-art img:visible").first(),
    ).toBeVisible();
    await expect(grid.locator(".calendar-art > svg")).toBeVisible();
    await expect(grid.locator(".calendar-total")).toContainText("3");
    expect(
      await grid.evaluate(
        (g) =>
          g.scrollWidth <= g.clientWidth &&
          [...g.querySelectorAll("button")].every(
            (b) =>
              b.scrollWidth <= b.clientWidth + 1 &&
              b.scrollHeight <= b.clientHeight + 1,
          ),
      ),
    ).toBe(true);
    await grid.screenshot({
      path: info.outputPath("day-covers-" + width + ".png"),
      animations: "disabled",
    });
  }
  await grid.getByRole("button", { name: /3 releases/ }).click();
  await expect(
    page.getByRole("dialog").locator(".release-day-card"),
  ).toHaveCount(3);
});

test("calendar distinguishes denied access from an empty month and retries", async ({
  page,
}) => {
  let denied = true;
  await page.addInitScript(() =>
    sessionStorage.setItem("bookadarr:opened", "1"),
  );
  await page.route("**/api/**", (r) => {
    const url = new URL(r.request().url());
    if (url.pathname === "/api/releases/calendar")
      return r.fulfill({
        json: {
          month: url.searchParams.get("month"),
          genres: [],
          choices: [],
          items: [],
          undated: [],
          status: denied ? "unavailable" : "ready",
          warning: denied ? "Catalogue denied access." : null,
        },
      });
    return r.fulfill({ json: common(url.pathname) });
  });
  await page.goto("/discover?view=calendar");
  await expect(
    page.getByText("Catalogue denied access.", { exact: false }),
  ).toBeVisible();
  await expect(page.getByText("No matching releases this month.")).toHaveCount(
    0,
  );
  denied = false;
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(
    page.getByText("No matching releases this month."),
  ).toBeVisible();
});

test("calendar separates dates and saves personal watch rules", async ({
  page,
}, info) => {
  await page.addInitScript(() =>
    sessionStorage.setItem("bookadarr:opened", "1"),
  );
  let rules: unknown[] = [];
  await page.route("**/api/**", (r) => {
    const url = new URL(r.request().url());
    const month = url.searchParams.get("month");
    if (url.pathname === "/api/releases/watchlist") {
      rules = r.request().postDataJSON().rules;
      return r.fulfill({ json: { rules } });
    }
    if (url.pathname === "/api/releases/calendar") {
      const base = {
        title: "Blue Gold",
        authors: ["Clive Cussler"],
        external_id: "1",
        provider: "hardcover",
        genres: ["thriller"],
        basis: "unknown",
      };
      return r.fulfill({
        json: {
          month,
          genres: ["thriller"],
          choices: ["thriller"],
          rules,
          undated: [],
          items: [
            { ...base, release_date: month + "-05", medium: "ebook" },
            {
              ...base,
              release_date: month + "-14",
              medium: "audio",
              basis: "audiobook",
            },
            {
              ...base,
              release_date: month + "-19",
              medium: "podcast",
              podcast_id: "show",
              title: "Diving deep",
              authors: ["Ocean radio"],
            },
          ],
        },
      });
    }
    return r.fulfill({ json: common(url.pathname) });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/discover?view=calendar&layout=agenda");
  await expect(page).toHaveURL(/library\?view=calendar&layout=agenda/);
  await expect(page.locator(".release-day-card")).toHaveCount(3);
  await page.getByText("Manage watchlist", { exact: false }).click();
  await page.getByLabel("Watch value").fill("Cussler");
  await page.getByRole("button", { name: "Add watch" }).click();
  await expect(page.getByLabel("Remove Cussler")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Watchlist only" }).click();
  await expect(page.locator(".release-day-card")).toHaveCount(2);
  await page.getByRole("button", { name: "Ebooks", exact: true }).click();
  await expect(page.locator(".release-day-card")).toHaveCount(1);
  await expect(page.locator(".release-day-card")).toContainText("Ebook");
  await page.screenshot({ path: info.outputPath("calendar.png") });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.getByText("Manage watchlist", { exact: false }).click();
  await page.getByLabel("Remove Cussler").click();
  await expect(page.locator(".release-day-card")).toHaveCount(0);
});

test("section toolbar fits phones and desktop", async ({ page }, info) => {
  test.setTimeout(90000);
  await page.addInitScript(() =>
    sessionStorage.setItem("bookadarr:opened", "1"),
  );
  await page.route("**/api/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    if (["/api/library/libraries", "/api/lists"].includes(path))
      return r.fulfill({ json: [] });
    if (path.includes("/podcasts"))
      return r.fulfill({
        json: {
          following: [],
          started: [],
          fresh: [],
          categories: [],
          suggested: [],
          popular: [],
        },
      });
    return r.fulfill({ json: common(path) });
  });
  for (const path of [
    "/requests",
    "/library",
    "/favourites",
    "/search",
    "/podcasts",
    "/settings",
    "/discover",
    "/discover?view=podcasts",
  ]) {
    await page.goto(path);
    const header = page.locator("header.topbar");
    const field = header.locator("input:visible");
    await expect(field, path).toHaveCount(1);
    for (const width of [320, 390, 1366]) {
      await page.setViewportSize({ width, height: 800 });
      const menu = header.locator(".layout-menu summary");
      await expect(menu).toBeVisible();
      const rect = await field.boundingBox();
      const btn = await menu.boundingBox();
      if (width > 720) {
        const bar = await header.locator("form:visible").first().boundingBox();
        expect(bar!.width, path).toBeLessThanOrEqual(680);
        expect(btn!.x, path).toBeGreaterThan(width - 130);
      }
      expect(rect!.width, path).toBeGreaterThan(90);
      expect(
        Math.abs(rect!.y + rect!.height / 2 - btn!.y - btn!.height / 2),
        path,
      ).toBeLessThan(4);
      await menu.click();
      const panel = header.locator(".layout-menu-panel");
      await expect(panel).toBeVisible();
      const box = await panel.boundingBox();
      expect(box!.x, path).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width, path).toBeLessThanOrEqual(width);
      await page.screenshot({
        animations: "disabled",
        path: info.outputPath(path.slice(1) + "-" + width + ".png"),
      });
      await page.keyboard.press("Escape");
    }
  }
});

test("book suggestions preview without adding, preserve focus and honour ownership", async ({
  page,
}, testInfo) => {
  const book = {
    ...work,
    provider: "hardcover",
    external_id: "13",
    publication_year: 1996,
    rating: 4.2,
    cover_url: "/test-cover.svg",
  };
  const owned = {
    ...work,
    availability: { ...work.availability, ebook: true, owned: true },
  };
  const writes: string[] = [];
  await page.route("**/test-cover.svg", (r) =>
    r.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 300"><rect width="200" height="300" fill="#16394b"/><circle cx="96" cy="172" r="65" fill="#efa454"/><path d="M0 150L200 191V300H0Z" fill="#286479"/><text x="100" y="47" font-family="serif" font-size="20" text-anchor="middle" fill="white">CLIVE CUSSLER</text><text x="100" y="269" font-family="serif" font-size="24" text-anchor="middle" fill="white">SHOCK WAVE</text></svg>',
    }),
  );
  await page.route("**/api/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    if (r.request().method() !== "GET") writes.push(path);
    if (path === "/api/metadata/search")
      return r.fulfill({
        json: {
          items: [
            book,
            {
              ...book,
              title: "Shock Wave: A Pacific Mystery",
              external_id: "14",
              authors: ["A. Writer"],
              cover_url: null,
            },
          ],
          known_works: { "13": owned },
          provider: "hardcover",
          has_more: false,
        },
      });
    if (path === "/api/metadata/books/hardcover/13")
      return r.fulfill({
        json: {
          book: {
            ...book,
            description:
              "<p><b>A <i>New York Times</i> bestseller</b><br />Ships &amp; mysteries</p><script>unwanted()</script><p>A mysterious force in the Pacific.</p>",
            series: [{ name: "Dirk Pitt", position: "13" }],
            editions: [
              {
                medium: "audio",
                narrators: ["Test Narrator"],
                runtime_minutes: 763,
              },
            ],
          },
          work: owned,
        },
      });
    return r.fulfill({ json: common(path) });
  });
  await page.goto("/search");
  const field = page.getByRole("combobox", { name: "Search books or authors" });
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await field.fill("Shock");
    await field.click();
    const list = page.getByRole("listbox", { name: "Book suggestions" });
    await expect(list).toContainText("In library");
    const bounds = await list.boundingBox();
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    await list.screenshot({
      path: testInfo.outputPath("suggestions-" + width + ".png"),
    });
    if (width === 1280) {
      await field.press("ArrowDown");
      await field.press("Enter");
    } else await list.getByRole("option").first().click();
    const dialog = page.getByRole("dialog", { name: "Book preview" });
    await expect(dialog).toContainText("Dirk Pitt #13");
    expect(await dialog.locator(".bs-description").textContent()).toBe(
      "A New York Times bestseller\nShips & mysteries\nA mysterious force in the Pacific.",
    );
    await expect(dialog).toContainText("12h 43m");
    await expect(dialog.getByRole("button", { name: "Add ebook" })).toHaveCount(
      0,
    );
    await expect(
      dialog.getByRole("button", { name: "Add audiobook" }),
    ).toBeVisible();
    expect(
      await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    await dialog.screenshot({
      path: testInfo.outputPath("preview-" + width + ".png"),
    });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("Shock");
  }
  expect(writes).toEqual([]);
  await field.press("Escape");
  await field.press("Enter");
  await expect(page).toHaveURL(/q=Shock/);
});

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

test("book actions reflect list requests independently without a Quick Add receipt", async ({
  page,
}) => {
  await page.addInitScript(() =>
    sessionStorage.setItem("bookadarr:opened", "1"),
  );
  let both = true;
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    if (
      url.pathname === "/api/requests" &&
      url.searchParams.get("work_id") === work.id
    ) {
      const target = {
        state: "wanted",
        selection_status: "waiting",
        next_action: "none",
      };
      return route.fulfill({
        json: {
          items: [
            {
              id: "list-request",
              work_id: work.id,
              approval_status: "approved",
              reasons: [{ kind: "list", active: true }],
              targets: [
                {
                  ...target,
                  slot: "ebook",
                  state: both ? "wanted" : "cancelled",
                },
                {
                  ...target,
                  slot: "audio",
                  attempt_state: both ? null : "downloading",
                  progress: both ? null : 0.45,
                },
              ],
            },
          ],
          total: 1,
        },
      });
    }
    return route.fulfill({ json: common(url.pathname) });
  });
  await page.goto("/books/work-1");
  const buttons = page
    .getByRole("group", { name: "Add to library" })
    .locator(".nn-split > button:not(.nn-book-preview)");
  await expect(buttons).toHaveText(["Ebook · Queued", "Audiobook · Queued"]);
  both = false;
  await page.reload();
  await expect(buttons).toHaveText([
    "Add ebook",
    "Audiobook · Downloading 45%",
  ]);
  await buttons.last().click();
  await expect(page).toHaveURL(/requests#request-list-request/);
});

test("related books show cached card details before the catalogue responds", async ({
  page,
}) => {
  await page.addInitScript(() =>
    sessionStorage.setItem("bookadarr:opened", "1"),
  );
  const next = {
    provider: "hardcover",
    external_id: "42",
    title: "The Jungle",
    authors: ["Clive Cussler"],
  };
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reads = 0;
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/discovery/related/work-1")
      return route.fulfill({ json: { items: [{ book: next }] } });
    if (path === "/api/metadata/books/hardcover/42") {
      reads++;
      await waiting;
      return route.fulfill({
        json: {
          book: { ...next, description: "A rescue mission in Myanmar." },
        },
      });
    }
    return route.fulfill({ json: common(path) });
  });
  await page.goto("/books/work-1");
  await page.locator(".nn-carousel-title", { hasText: "The Jungle" }).click();
  await expect(page.locator("h1")).toHaveText("The Jungle");
  await expect(page.getByText("Loading book details…")).toBeVisible();
  await expect(page.getByText(/Hardcover/i)).toHaveCount(0);
  release();
  await expect(page.getByText("A rescue mission in Myanmar.")).toBeVisible();
  await page.goBack();
  await page.locator(".nn-carousel-title", { hasText: "The Jungle" }).click();
  await expect(page.getByText("A rescue mission in Myanmar.")).toBeVisible();
  expect(reads).toBe(1);
});

test("small screens keep long titles and library review filters readable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.addInitScript(() => {
    sessionStorage.setItem("bookadarr:opened", "1");
    localStorage.setItem("bookadarr:theme", "kindle");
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
  const deadline = new Date(Date.now() + 180000).toISOString();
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
      path === "/api/requests/counts"
        ? { active: 4 }
        : path === "/api/requests"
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
                    retry_at: deadline,
                    retry_reason: "timeout",
                  },
                  {
                    slot: "audio",
                    state: "wanted",
                    next_action: "none",
                    selection_status: "running",
                  },
                ]),
                request("two", "The Assassin", [
                  {
                    slot: "ebook",
                    ...live,
                    progress: 1,
                    attempt_state: "complete",
                    import_state: "importing",
                    processing_stage: "Importing",
                    processing_percent: 64,
                  },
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
                    slot: "ebook",
                    ...live,
                    progress: 1,
                    attempt_state: "complete",
                    import_state: "inspecting",
                  },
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
  await expect(page.locator(".opening-logo")).toHaveCount(0, { timeout: 9000 });
  await expect(page.locator(".requests-page h1")).toHaveText("Downloads");
  await expect(page.locator(".requests-count")).toHaveText("4 requests");
  const retry = page.locator(".request-state-line time");
  await expect(retry).toBeVisible();
  await expect(retry.locator("..")).toContainText("Timed out");
  const before = await retry.innerText();
  await expect(retry).not.toHaveText(before);
  await expect(page.locator(".sidebar .nav-count")).toHaveText(
    "4 active requests",
  );
  const badge = page.locator(".sidebar .nav-count");
  const checkBadge = async (open = false) => {
    const count = (await badge.boundingBox())!;
    const icon = (await page.locator(".downloads-icon svg").boundingBox())!;
    expect(count.width).toBe(count.height);
    expect(count.x + count.width / 2).toBeGreaterThan(icon.x + icon.width);
    // Closed: on the icon's corner. Open: to the right of the word, level with it.
    if (open) {
      expect(count.x).toBeGreaterThan(icon.x + 100);
      expect(
        Math.abs(count.y + count.height / 2 - icon.y - icon.height / 2),
      ).toBeLessThan(3);
    } else expect(count.y).toBeLessThan(icon.y);
    await expect(badge).toHaveCSS("border-radius", "50%");
    await expect(badge).toBeInViewport({ ratio: 0.99 });
  };
  await checkBadge();
  const rail = page.locator(".sidebar");
  const library = rail.locator('[data-label="Library"]');
  await expect(rail).toHaveCSS("width", "68px");
  await library.hover();
  await expect(library).toHaveCSS("font-size", "0px");
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await expect(library).toHaveCSS("font-size", "14px");
  await expect(rail.locator(".brand span")).toHaveCount(0);
  await checkBadge(true);
  await expect(page.locator(".workspace")).toHaveCSS("margin-left", "212px");
  await page.reload();
  const collapse = page.getByRole("button", { name: "Collapse sidebar" });
  await expect(collapse).toHaveAttribute("aria-expanded", "true");
  await expect(rail).toHaveCSS("width", "212px");
  await page.screenshot({ path: testInfo.outputPath("expanded.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(collapse).toBeHidden();
  await expect(library).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await collapse.click();
  await expect(rail).toHaveCSS("width", "68px");
  const cog = (await page
    .locator("#main-navigation .nav-settings")
    .boundingBox())!;
  expect(cog.x).toBeLessThan(20);
  expect(page.viewportSize()!.height - cog.y - cog.height).toBeLessThan(20);
  const table = page.getByRole("table");
  await expect(table.getByRole("columnheader")).toHaveText([
    "Title",
    "Format",
    "Date added",
    "Status",
  ]);
  await expect(table.locator(".request-by")).toHaveCount(0);
  await expect(table.locator(".request-added").first()).toHaveText(/24/);
  await expect(table.locator(".request-row-meta").first()).toHaveText(
    "Clive Cussler",
  );
  await expect(table.getByRole("progressbar")).toHaveCount(3);
  await expect(
    table.getByText("Stalled · 99.92%", { exact: true }),
  ).toBeVisible();
  await expect(table).not.toContainText("Downloading 100%");
  await expect(table).toContainText("42% · ETA 4m");
  await expect(table).toContainText("Importing 64%");
  await expect(table).toContainText("Inspecting");
  await expect(table).toContainText("Downloading · 42% · ETA 4m");
  await expect(table).not.toContainText("Wanted");
  await expect(
    table.getByRole("button", { name: "Manual selection · Audiobook" }),
  ).toHaveCount(0);
  const automatic = table.getByRole("rowgroup", { name: "Shock Wave request" });
  await expect(automatic.getByText("Queued", { exact: true })).toBeVisible();
  await expect(automatic).toContainText("Timed out · Retry in");
  await expect(
    automatic.locator("time[datetime]").filter({ hasText: "Retry in" }),
  ).toHaveAttribute("datetime", deadline);
  await expect(automatic.getByText("Searching", { exact: true })).toBeVisible();
  await expect(automatic.getByRole("link", { name: /Manual/ })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("desktop.png") });
  await table.getByLabel("Filter by book").fill("shock");
  await table.getByLabel("Filter by format").selectOption("Audiobook");
  await table.getByLabel("Filter by date added").fill("2026-12-24");
  await table.getByLabel("Filter by status").selectOption("Searching");
  await expect(table.locator(".request-ledger-row:visible")).toHaveCount(1);
  await expect(automatic).toContainText("Audiobook");
  await table.getByLabel("Filter by status").selectOption("Queued");
  await expect(
    page.getByText("No downloads match these filters."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(table.getByRole("progressbar")).toHaveCount(3);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath("mobile.png") });
  const nav = page.locator("#main-navigation");
  expect(await nav.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(
    true,
  );
  await expect(nav.getByRole("link", { name: "Downloads" })).toBeInViewport({
    ratio: 0.99,
  });
  await checkBadge();
  await nav.evaluate((el) => {
    el.scrollLeft = el.scrollWidth;
  });
  await expect(nav.getByRole("link", { name: "Settings" })).toBeInViewport({
    ratio: 0.99,
  });
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 740 });
    if (width === 390) {
      await page.evaluate(() => {
        localStorage.setItem("bookadarr:theme", "kindle");
        window.dispatchEvent(
          new StorageEvent("storage", { key: "bookadarr:theme" }),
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

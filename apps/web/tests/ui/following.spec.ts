import { expect, test, type Page } from "../fixtures";

// Keep the offline worker from intercepting the mocked follow and book APIs.
test.use({ serviceWorkers: "block" });

async function fixture(page: Page, initiallyFollowing = false) {
  let exists = initiallyFollowing;
  const extraFollows = new Set<number>();
  const created: number[] = [];
  let excluded = false;
  let active = false;
  let enabled = true;
  let generation = 1;
  let refreshing = false;
  let catalogRevision = "initial";
  let lastPreview: Record<string, unknown> = {};
  const filters = {
    compilations: false,
    box_sets: false,
    anthologies: false,
    non_main_series: false,
    coauthored: true,
    language: null,
  };
  const profile = {
    id: null,
    name: "My download settings",
    generation: 0,
    effective_revision: "a".repeat(64),
    preferences: { desired_media: "audio" },
    origins: {},
    scope_origins: {},
  };
  const configuration = {
    mode: "browse",
    specification: { mode: "audio" },
    profile,
    downloader_id: null,
    downloader_generation: null,
    routes: {},
  };
  const follow = (id = 9) => ({
    list_id: id === 9 ? "follow-list" : "follow-list-two",
    name: id === 9 ? "Ursula K. Le Guin" : "Another Author",
    source_kind: "author",
    external_id: String(id),
    filters,
    mode: "browse",
    active,
    subscription: {
      id: "subscription",
      generation,
      enabled,
      state: "idle",
      provider: "hardcover",
      source_kind: "author",
      message: enabled ? "Catalog verified: 2 books" : "Follow paused",
      observed_count: 2,
      excluded_count: excluded ? 1 : 0,
      completeness: "verified-observation",
      last_success_at: "2026-09-23T12:00:00Z",
    },
  });
  const books = [
    {
      work_id: "work-one",
      external_id: "42",
      title: "A Wizard of Earthsea",
      authors: ["Ursula K. Le Guin"],
      cover_url: "https://assets.hardcover.app/wizard.jpg",
      release_date: "1968-01-01",
      upcoming: false,
      included: true,
      ebook: true,
      audio: false,
      stale: false,
      follow_names: [],
    },
    {
      work_id: "work-two",
      external_id: "43",
      title: "The Tombs of Atuan",
      authors: ["Ursula K. Le Guin"],
      cover_url: "https://assets.hardcover.app/atuan.jpg",
      release_date: "1971-01-01",
      upcoming: false,
      included: true,
      ebook: false,
      audio: false,
      stale: false,
      follow_names: [],
    },
    {
      work_id: "work-three",
      external_id: "44",
      title: "Sample future publication",
      authors: ["Ursula K. Le Guin"],
      cover_url: null,
      release_date: "2100-10-20",
      upcoming: true,
      included: true,
      ebook: false,
      audio: false,
      stale: false,
      follow_names: ["Ursula K. Le Guin"],
    },
  ];
  const catalogBooks = () => (refreshing ? books.slice(0, 2) : books);
  const summary = () => ({
    list_id: "follow-list",
    name: "Ursula K. Le Guin",
    source_kind: "author",
    external_id: "9",
    image_url: null,
    followed_at: "2026-09-23T12:00:00Z",
    enabled,
    state: refreshing ? "queued" : "idle",
    message: "Catalog verified",
    complete: true,
    last_success_at:
      catalogRevision === "initial"
        ? "2026-09-23T12:00:00Z"
        : "2026-09-28T12:00:00Z",
    mode: "browse",
    active,
    total_books: catalogBooks().length,
    library_books: 1,
    upcoming_books: refreshing ? 0 : 1,
    undated_books: 0,
    recent_books: 0,
    missing_books: 1,
    next_release: refreshing ? null : books[2],
    latest_books: [books[1], books[0]],
  });
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();
    if (path === "/api/catalog/cover-image") return route.fallback();
    let data: unknown = [];
    if (path === "/api/auth/me")
      data = {
        user: {
          id: "reader",
          role: "member",
          username: "reader",
          display_name: "Reader",
          permissions: ["request", "automate"],
          onboarding_status: "complete",
        },
        csrf_token: "fixture",
      };
    else if (path === "/api/requests")
      data = { items: [], total: 0, next_offset: null };
    else if (path.startsWith("/api/acquisition/preferences/"))
      data = { effective: { desired_media: "both" } };
    else if (path === "/api/setup/onboarding") data = { status: "completed" };
    else if (path === "/api/metadata/authors/hardcover/9")
      data = {
        author: { external_id: "9", name: "Ursula K. Le Guin" },
        books: [],
        has_more: false,
        page: 1,
        known_works: {},
      };
    else if (path === "/api/following/overview") {
      const matches =
        exists &&
        !(refreshing && url.searchParams.get("filter") === "upcoming") &&
        url.searchParams.get("kind") !== "series" &&
        "ursula k. le guin".includes(
          (url.searchParams.get("q") || "").toLowerCase(),
        );
      data = {
        items: matches ? [summary()] : [],
        total: matches ? 1 : 0,
        authors: exists ? 1 : 0,
        series: 0,
        pending_sync: refreshing,
        catalog_revision: catalogRevision,
        offset: 0,
        limit: 20,
      };
    } else if (path === "/api/following/releases") {
      data = {
        items: exists && !refreshing ? [books[2]] : [],
        total: exists && !refreshing ? 1 : 0,
        offset: 0,
        limit: 24,
      };
    } else if (path === "/api/following/follow-list/books") {
      const filter = url.searchParams.get("filter");
      const selected = catalogBooks().filter((b) =>
        filter === "library"
          ? b.ebook
          : filter === "upcoming"
            ? b.upcoming
            : true,
      );
      data = { items: selected, total: selected.length, offset: 0, limit: 12 };
    } else if (path.endsWith("/reader-details")) {
      data = {
        external_id: "42",
        authors: [
          { external_id: "9", name: "Ursula K. Le Guin" },
          { external_id: "10", name: "Another Author" },
        ],
        reviews: [],
      };
    } else if (path === "/api/catalog/works/work-one") {
      data = {
        id: "work-one",
        title: "A Wizard of Earthsea",
        authors: ["Ursula K. Le Guin", "Another Author"],
        availability: { owned: true, ebook: true, audio: false, stale: false },
      };
    } else if (path === "/api/metadata/works/work-one") {
      data = {
        sources: [
          { provider: "hardcover", external_id: "42", book: {}, series: [] },
        ],
        fields: {},
        versions: [],
        versions_total: 0,
      };
    } else if (path === "/api/metadata/books/hardcover/42") {
      data = {
        book: {
          provider: "hardcover",
          external_id: "42",
          title: "A Wizard of Earthsea",
          authors: ["Ursula K. Le Guin", "Another Author"],
          editions: [],
        },
        work: null,
      };
    } else if (path.includes("quick-add/latest")) data = null;
    else if (path === "/api/following") {
      if (method === "POST") {
        const id = route.request().postDataJSON().external_id;
        created.push(id);
        if (id === 9) exists = true;
        else extraFollows.add(id);
        data = follow(id);
      } else
        data = [
          ...(exists ? [follow()] : []),
          ...[...extraFollows].map((id) => follow(id)),
        ];
    } else if (path === "/api/following/follow-list") {
      if (method === "DELETE") {
        exists = false;
        return route.fulfill({ status: 204 });
      }
      enabled = route.request().postDataJSON().enabled;
      generation++;
      data = follow();
    } else if (path.endsWith("/subscription/observations/book-one")) {
      excluded = route.request().postDataJSON().excluded;
      return route.fulfill({ status: 204 });
    } else if (path.endsWith("/subscription/observations"))
      data = {
        total: 2,
        offset: 0,
        limit: 50,
        items: [
          {
            id: "book-one",
            work_id: "work-one",
            title: "A Wizard of Earthsea",
            excluded,
            present: true,
            filter_reason: null,
          },
          {
            id: "book-two",
            work_id: "work-two",
            title: "Earthsea Box Set",
            excluded: false,
            present: true,
            filter_reason: "Box set",
          },
        ],
      };
    else if (path.endsWith("/acquisition/books"))
      data = { items: [], total: 0 };
    else if (path === "/api/acquisition/selections/options")
      data = { downloaders: [], destinations: [] };
    else if (path === "/api/acquisition/profiles") data = [profile];
    else if (path.endsWith("/acquisition/preview")) {
      lastPreview = route.request().postDataJSON();
      data = { id: "preview" };
    } else if (path.endsWith("/previews/preview"))
      data = {
        id: "preview",
        configuration,
        records: [],
        total: 1,
        selected: 0,
        counts: { owned: 0, missing: 1, excluded: 1 },
      };
    else if (path.endsWith("/activate")) {
      active = true;
      data = {
        id: "policy",
        revision: 1,
        generation: 1,
        active,
        configuration,
        counts: {},
        message: "Browse mode",
      };
    } else if (path.endsWith("/acquisition"))
      data = active
        ? {
            id: "policy",
            revision: 1,
            generation: 1,
            active,
            configuration,
            counts: {},
            message: "Browse mode",
          }
        : null;
    return route.fulfill({ json: data });
  });
  return {
    preview: () => lastPreview,
    created,
    startRefresh: () => {
      refreshing = true;
    },
    completeRefresh: () => {
      refreshing = false;
      catalogRevision = "completed";
    },
  };
}

async function reviewFollow(page: Page) {
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Next" }).click();
  await expect(
    dialog.getByRole("radio", { name: "Ebooks and audiobooks" }),
  ).toBeChecked();
  await expect(
    dialog.getByRole("checkbox", { name: "Include missing back catalogue" }),
  ).not.toBeChecked();
  await dialog.getByRole("radio", { name: "Follow only" }).check();
  await dialog.getByRole("button", { name: "Review" }).click();
  await dialog.getByRole("button", { name: "Follow author" }).click();
}

test("author follow verifies catalog, defaults to future only, and keeps exclusions", async ({
  page,
}, testInfo) => {
  const state = await fixture(page);
  await page.goto("/authors/hardcover/9");
  await page
    .getByRole("button", { name: "Follow author", exact: true })
    .click();
  await expect(page).toHaveURL(/authors\/hardcover\/9$/);
  const portraitBefore = await page.locator(".author-portrait").boundingBox();
  expect(state.created).toEqual([]);
  await expect(
    page.getByRole("checkbox", { name: "Compilations" }),
  ).not.toBeChecked();
  await expect(
    page.getByRole("checkbox", { name: "Box sets" }),
  ).not.toBeChecked();
  await expect(
    page.getByRole("checkbox", { name: "Anthologies" }),
  ).not.toBeChecked();
  await page
    .getByRole("dialog")
    .screenshot({ path: testInfo.outputPath("criteria.png") });
  await reviewFollow(page);
  await expect(
    page.getByRole("button", { name: "Follow settings & downloads" }),
  ).toBeVisible();
  expect(state.created).toEqual([9]);
  const portraitAfter = await page.locator(".author-portrait").boundingBox();
  expect(portraitAfter?.y).toBe(portraitBefore?.y);

  await page.screenshot({
    path: testInfo.outputPath("following-desktop.png"),
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Unfollow Ursula K. Le Guin" })
    .click();
  await expect(
    page.getByRole("button", { name: "Follow author", exact: true }),
  ).toBeVisible();
  await page.goto("/following?list=00000000-0000-0000-0000-000000000010");
  await expect(
    page.getByRole("heading", { name: "Manage following" }),
  ).toHaveCount(0);
});

for (const selected of [2, 0, -1])
  test(
    "download all reviews author criteria before activation with " +
      selected +
      " missing books",
    async ({ page }, testInfo) => {
      const state = await fixture(page);
      const writes: string[] = [];
      page.on("request", (r) => {
        if (r.method() === "POST") writes.push(new URL(r.url()).pathname);
      });
      await page.route("**/api/acquisition/selections/options", (r) =>
        r.fulfill({
          json: {
            downloaders: [
              {
                id: "client",
                ready: true,
                generation: 1,
                source_key: "client",
              },
            ],
            destinations: ["audio", "ebook"].map((medium) => ({
              id: medium,
              medium,
              source_key: "client",
              ready: true,
              automatic_import_ready: true,
              revision: 1,
            })),
          },
        }),
      );
      await page.route("**/api/lists/follow-list?*", (r) =>
        r.fulfill({
          json: { items: [], matched: 0, content_revision: "a".repeat(64) },
        }),
      );
      await page.route(
        "**/api/lists/follow-list/acquisition/previews/preview?*",
        (r) =>
          r.fulfill({
            json: {
              id: "preview",
              configuration: { mode: "automatic" },
              records: [],
              total: 3,
              selected: Math.max(0, selected),
            },
          }),
      );
      await page.setViewportSize({ width: 360, height: 760 });
      await page.goto("/authors/hardcover/9");
      await page
        .getByRole("button", {
          name: selected < 0 ? "Follow author" : "Download all",
          exact: true,
        })
        .click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("checkbox", { name: "Box sets" }).check();
      await dialog.getByLabel("Edition language").fill("EN");
      await dialog.screenshot({ path: testInfo.outputPath("books.png") });
      await dialog.getByRole("button", { name: "Next" }).click();
      await dialog
        .getByRole("radio", { name: "Ebooks and audiobooks" })
        .check();
      await dialog.screenshot({ path: testInfo.outputPath("formats.png") });
      await dialog.getByRole("button", { name: "Review" }).click();
      await expect(dialog).toContainText("box sets");
      await expect(dialog).toContainText("EN");
      await dialog.getByRole("button", { name: "Back" }).click();
      await expect(
        dialog.getByRole("radio", { name: "Ebooks and audiobooks" }),
      ).toBeChecked();
      await dialog.getByRole("button", { name: "Review" }).click();
      await dialog.screenshot({ path: testInfo.outputPath("review.png") });
      expect(writes).toEqual([]);
      expect(
        await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
      const follow = page.waitForRequest(
        (r) => r.method() === "POST" && r.url().endsWith("/api/following"),
      );
      await dialog
        .getByRole("button", {
          name: selected < 0 ? "Follow author" : "Download all",
        })
        .click();
      expect((await follow).postDataJSON().filters).toMatchObject({
        language: "en",
        box_sets: true,
      });
      await expect(dialog).toContainText(
        selected < 0
          ? "New releases will be added and downloaded automatically"
          : selected
            ? "2 books queued"
            : "Future matches will be requested automatically",
      );
      expect(state.preview()).toMatchObject({
        select_all_missing: selected >= 0,
        specification: { mode: "both" },
      });
      expect(writes.filter((p) => p.endsWith("/activate"))).toHaveLength(1);
    },
  );

test("Following is usable at a narrow viewport", async ({ page }, testInfo) => {
  await fixture(page, true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/following");
  await expect(
    page.getByRole("heading", { name: "Following", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.screenshot({
    path: testInfo.outputPath("following-mobile.png"),
    fullPage: true,
  });
});

test("Following shows library coverage, releases, and useful filtered books", async ({
  page,
}, testInfo) => {
  await fixture(page, true);
  await page.goto("/following");
  const author = page.getByRole("article", {
    name: "Ursula K. Le Guin",
    exact: true,
  });
  await expect(
    author.getByRole("button", { name: "3 books in catalog" }),
  ).toBeVisible();
  await expect(
    author.getByRole("button", { name: "1 in library" }),
  ).toBeVisible();
  await expect(
    author.getByRole("button", { name: "1 upcoming" }),
  ).toBeVisible();
  await author.getByRole("button", { name: "1 in library" }).click();
  await expect(
    author.getByRole("heading", { name: "In your library", exact: true }),
  ).toBeVisible();
  await expect(
    author
      .locator(".follow-expanded")
      .getByRole("link", { name: "A Wizard of Earthsea", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("following-overview-desktop.png"),
    fullPage: true,
  });
  await page.getByLabel("Search followed authors").fill("Nobody");
  await page
    .getByRole("button", { name: "Search follows", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "No matching follows" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await page.getByRole("tab", { name: "Releases", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Releases from your follows" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Sample future publication", exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: /Authors/ }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    author.getByRole("link", { name: "Manage Ursula K. Le Guin" }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.screenshot({
    path: testInfo.outputPath("following-overview-mobile.png"),
    fullPage: true,
  });
});

for (const path of ["/books/work-one", "/discover/books/hardcover/42"]) {
  test("follow specific co-authors in place from " + path, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const state = await fixture(page);
    await page.goto(path);
    await page
      .locator(".reader-actions, .author-line")
      .getByText("Follow authors", { exact: true })
      .click();
    const first = page.locator(".book-author-follows li").filter({
      has: page.getByRole("link", { name: "Ursula K. Le Guin", exact: true }),
    });
    const second = page.locator(".book-author-follows li").filter({
      has: page.getByRole("link", { name: "Another Author", exact: true }),
    });
    await first
      .getByRole("button", { name: "Follow author", exact: true })
      .click();
    await reviewFollow(page);
    await expect(
      first.getByRole("button", { name: "Unfollow Ursula K. Le Guin" }),
    ).toBeVisible();
    await expect(
      second.getByRole("button", { name: "Follow author", exact: true }),
    ).toBeVisible();
    expect(state.created).toEqual([9]);
    expect(new URL(page.url()).pathname).toBe(path);
    await first
      .getByRole("link", { name: "Ursula K. Le Guin", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Unfollow Ursula K. Le Guin" }),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("failed follow stays on the author page and can be retried", async ({
  page,
}) => {
  await fixture(page);
  let disconnected = true;
  await page.route("**/api/following", async (route) => {
    if (route.request().method() === "POST" && disconnected)
      return route.fulfill({
        status: 409,
        json: {
          detail: "Connect and enable your Hardcover account in Metadata first",
        },
      });
    return route.fallback();
  });
  await page.goto("/authors/hardcover/9");
  await page
    .getByRole("button", { name: "Follow author", exact: true })
    .click();
  await reviewFollow(page);
  await expect(page.getByRole("alert")).toContainText("Connect and enable");
  await expect(
    page.getByRole("link", { name: "Connection settings" }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("dialog")
      .getByRole("button", { name: "Follow author", exact: true }),
  ).toBeEnabled();
  expect(new URL(page.url()).pathname).toBe("/authors/hardcover/9");
  disconnected = false;
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Follow author", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Unfollow Ursula K. Le Guin" }),
  ).toBeFocused();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("catalog completion refreshes the shelf and an open book list", async ({
  page,
}) => {
  const state = await fixture(page, true);
  state.startRefresh();
  await page.clock.install();
  await page.goto("/following");
  const author = page.getByRole("article", {
    name: "Ursula K. Le Guin",
    exact: true,
  });
  await author.getByRole("button", { name: "2 books in catalog" }).click();
  const expanded = author.getByRole("region", {
    name: "Ursula K. Le Guin books",
  });
  await expect(
    expanded.getByRole("link", { name: "A Wizard of Earthsea", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Coming up", exact: true }),
  ).toHaveCount(0);
  state.completeRefresh();
  await page.clock.fastForward(5000);
  await expect(
    author.getByRole("button", { name: "3 books in catalog" }),
  ).toBeVisible();
  await expect(
    expanded.getByRole("link", {
      name: "Sample future publication",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Coming up", exact: true })
      .getByRole("link", { name: "Sample future publication", exact: true }),
  ).toBeVisible();
});

for (const tab of ["authors", "releases"]) {
  test(
    "hidden pending follows refresh the " + tab + " view",
    async ({ page }) => {
      const state = await fixture(page, true);
      state.startRefresh();
      await page.clock.install();
      await page.goto("/following?filter=upcoming&tab=" + tab);
      if (tab === "authors") {
        await expect(
          page.getByRole("heading", { name: "No matching follows" }),
        ).toBeVisible();
      } else {
        await expect(
          page.getByText("No announced releases from your follows.", {
            exact: false,
          }),
        ).toBeVisible();
      }
      state.completeRefresh();
      await page.clock.fastForward(5000);
      const region = page.getByRole("region", {
        name: tab === "authors" ? "Coming up" : "Followed releases",
        exact: true,
      });
      await expect(
        region.getByRole("link", {
          name: "Sample future publication",
          exact: true,
        }),
      ).toBeVisible();
      if (tab === "authors") {
        await expect(
          page.getByRole("button", { name: "3 books in catalog" }),
        ).toBeVisible();
      }
    },
  );
}

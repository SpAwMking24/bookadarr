import { emptyDiscoveryHome, expect, test } from "../fixtures";

test.use({ serviceWorkers: "block", reducedMotion: "reduce" });

for (const access of [true, false])
  test(
    "For you mixes available formats and routes genres: " + access,
    async ({ page }) => {
      const requests: string[] = [];
      const home = emptyDiscoveryHome();
      await page.route("**/api/**", (r) => {
        const url = new URL(r.request().url());
        const p = url.pathname;
        requests.push(p);
        if (p === "/api/discovery/layout" && r.request().method() === "PUT") {
          home.layout = r.request().postDataJSON();
          return r.fulfill({ json: home.layout });
        }
        const medium = url.searchParams.get("medium") || "ebook";
        const art = (n: number) =>
          "data:image/svg+xml," +
          encodeURIComponent(
            `<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"><rect width="60" height="60" fill="rgb(${n * 50},80,120)"/></svg>`,
          );
        const book = {
          title: medium === "audio" ? "Ocean audio" : "Ocean book",
          authors: ["Alex"],
          provider: "local",
          genres: [],
        };
        const data: Record<string, unknown> = {
          "/api/auth/me": {
            user: {
              id: "reader",
              role: "member",
              display_name: "Reader",
              permissions: [],
              onboarding_status: "complete",
              podcast_access: access,
            },
            csrf_token: "test",
          },
          "/api/setup/onboarding": { status: "completed" },
          "/api/discovery/home": home,
          "/api/metadata/account": { enabled: access },
          "/api/discovery/hardcover/trending": {
            title: "Trending",
            status: "ready",
            items: [],
          },
          "/api/discovery/library": {
            items: [
              {
                book,
                work: {
                  ...book,
                  id: medium,
                  availability: { owned: true, [medium]: true },
                },
              },
            ],
            status: "ready",
          },
          "/api/magazines/categories": {},
          "/api/magazines/classification": {},
          "/api/magazines/discovery": ["Science", "Food & Drink", "Travel"],
          "/api/podcasts/discover": {
            categories: ["Arts & Culture", "Music", "History"],
            suggested: [],
            popular: (url.searchParams.get("category") ? [1, 2, 3] : [1]).map(
              (n) => ({
                title: "Ocean talk",
                author: "Ocean Radio",
                feed_url: "https://example.org/feed" + n,
                artwork_url: art(n),
              }),
            ),
          },
        };
        if (p.startsWith("/api/magazines/discovery/"))
          return r.fulfill({
            json: [1, 2, 3].map((n) => ({
              name: "Ocean Weekly",
              label: "May",
              id: String(n),
              rank: n,
              cover: art(n),
            })),
          });
        return r.fulfill({
          json:
            data[p] ?? (p.includes("magazines") ? [] : { items: [], total: 0 }),
        });
      });
      await page.goto("/discover");
      const mix = page.getByRole("region", { name: "Your mix" });
      for (const kind of [
        "ebook",
        "magazine",
        "audio",
        ...(access ? ["podcast"] : []),
      ])
        await expect(mix.locator('[data-kind="' + kind + '"]')).toHaveCount(1);
      const genres = page.getByRole("region", { name: "Browse genres" });
      await expect(genres.locator(".nn-genre-tile")).toHaveCount(4);
      if (access) {
        await page.setViewportSize({ width: 1300, height: 900 });
        const panel = page.locator('[data-shelf="genres"]');
        const grip = panel.getByRole("button", { name: "Resize Genres" });
        const board = page.locator(".discover-board");
        const mixCard = page.locator('[data-shelf="mix"]');
        const master = page.locator(".topbar .layout-menu > summary");
        const cards = board.locator(":scope > [data-shelf]");
        await expect(cards.locator(".card-size")).toHaveCount(
          await cards.count(),
        );
        await expect(cards.locator(".card-layout")).toHaveCount(
          await cards.count(),
        );
        await mixCard
          .getByRole("button", { name: "Layout for Your mix" })
          .click();
        await mixCard
          .getByRole("button", { name: "Grid", exact: true })
          .click();
        await expect(mixCard).toHaveAttribute("data-card-layout", "Grid");
        await mix.getByRole("heading", { name: "Your mix" }).click();
        const layout = await page.evaluate(() => {
          const root = document.documentElement;
          const previous = root.dataset.layout;
          root.dataset.layout = "list";
          return previous;
        });
        for (const width of [1920, 390]) {
          await page.setViewportSize({ width, height: 900 });
          const shelf = mix.locator(".discovery-shelf");
          await expect(shelf).toHaveCSS("grid-auto-flow", "row");
          const boxes = await shelf
            .locator("li[data-kind]")
            .evaluateAll((items) =>
              items.map((item) => {
                const card = item.firstElementChild!.getBoundingClientRect();
                const cover = item
                  .querySelector(".book-cover,.mag-cover,.show-art")!
                  .getBoundingClientRect();
                const title = item
                  .querySelector(".book-card > h3,.podcast-card > strong")!
                  .getBoundingClientRect();
                const subtitle = item
                  .querySelector(".book-card > p,.podcast-card > small")!
                  .getBoundingClientRect();
                return [
                  subtitle.top >= title.bottom + 2,
                  card.height,
                  cover.width,
                  title.left - card.left,
                  Math.round(cover.top + cover.height / 2 - card.top),
                ];
              }),
            );
          expect(boxes).toEqual(Array(4).fill([true, 99, 52, 66, 49]));
          expect(
            await shelf.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
          ).toBe(true);
          if (process.env.MIX_DIR)
            await mix.screenshot({
              path: process.env.MIX_DIR + "/mix-" + width + ".png",
            });
        }
        await page.evaluate((previous) => {
          if (previous) document.documentElement.dataset.layout = previous;
          else delete document.documentElement.dataset.layout;
        }, layout);
        await page.setViewportSize({ width: 1300, height: 900 });
        await mixCard
          .getByRole("button", { name: "Layout for Your mix" })
          .click();
        await mixCard.getByRole("button", { name: "Hide Your mix" }).click();
        await expect(mixCard).toHaveCount(0);
        await page.reload();
        await master.click();
        const toggle = page.getByRole("switch", { name: "Your mix" });
        await expect(toggle).not.toBeChecked();
        const preset = async (name: string) =>
          page
            .getByRole("group", { name: "Discover presets" })
            .getByRole("button", { name, exact: true })
            .click();
        await preset("Mixed");
        await expect(mixCard).toHaveCount(1);
        await preset("Magazines only");
        await expect(cards).toHaveCount(2);
        await expect(board.locator(".chart-issues")).toHaveCount(1);
        await expect(
          board.locator(".nn-genre-tile:not(.media-genre)"),
        ).toHaveCount(0);
        await preset("Podcasts only");
        await expect(cards).toHaveCount(2);
        await expect(board.locator(".chart-shows")).toHaveCount(1);
        await expect(board.locator(".chart-issues")).toHaveCount(0);
        await preset("Books only");
        await expect(board.locator(".media-genre")).toHaveCount(0);
        await expect(board.locator('[data-shelf="library"]')).toContainText(
          "Ocean book",
        );
        await preset("Audiobooks only");
        await expect(cards).toHaveCount(2);
        await expect(board.locator('[data-shelf="library"]')).toContainText(
          "Ocean audio",
        );
        await page.reload();
        await expect(board.locator('[data-shelf="library"]')).toContainText(
          "Ocean audio",
        );
        await master.click();
        await preset("Custom");
        await expect(toggle).not.toBeChecked();
        await toggle.click();
        await expect(mixCard).toHaveAttribute("data-card-layout", "Grid");
        await master.click();
        await mixCard
          .getByRole("button", { name: "Size options for Your mix" })
          .click();
        await mixCard
          .getByRole("button", { name: "Short", exact: true })
          .click();
        await expect(mixCard).toHaveCSS("height", "260px");
        await page.keyboard.press("Escape");
        const total = (await board.boundingBox())!.width;
        await grip.click();
        await panel.getByRole("button", { name: "Full", exact: true }).click();
        await panel.getByRole("button", { name: "Short", exact: true }).click();
        await page.reload();
        await expect(grip).toBeVisible();
        expect((await panel.boundingBox())!.width).toBeCloseTo(total, 0);
        await expect(panel).toHaveCSS("height", "260px");
        await expect(panel.locator(".discover-more")).toBeInViewport();
        await grip.scrollIntoViewIfNeeded();
        const g = (await grip.boundingBox())!;
        await page.mouse.move(g.x + 12, g.y + 12);
        await page.mouse.down();
        await page.mouse.move(g.x + 12 - total / 3, g.y + 72, { steps: 8 });
        await page.mouse.up();
        await expect(panel).toHaveCSS("height", "320px");
        expect((await panel.boundingBox())!.width).toBeCloseTo(
          ((total - 9) * 2) / 3,
          0,
        );
        await page.setViewportSize({ width: 390, height: 900 });
        expect((await panel.boundingBox())!.width).toBeCloseTo(
          (await board.boundingBox())!.width,
          0,
        );
        await grip.click();
        await panel.getByRole("button", { name: "Reset size" }).click();
        await expect(panel).toHaveAttribute("data-fixed-height", "false");
        for (const width of [1300, 390]) {
          await page.setViewportSize({ width, height: 900 });
          const a = await page.locator('[data-shelf="genres"]').boundingBox();
          const b = await page
            .locator('[data-shelf="shortcuts"]')
            .boundingBox();
          expect(a!.y === b!.y).toBe(width > 960);
          const links = page.locator(
            ".discover-module:is([data-shelf=genres],[data-shelf=podcasts],[data-shelf=top-magazines],[data-shelf=trending]) .discover-more",
          );
          await expect(links).toHaveCount(4);
          for (const link of await links.all()) {
            await expect(link.locator("svg.lucide-arrow-right")).toHaveCount(1);
            const metrics = await link.evaluate((el) => {
              const box = el
                .closest(".discover-module")!
                .getBoundingClientRect();
              const rect = el.getBoundingClientRect();
              const css = getComputedStyle(el);
              return [
                Math.round(box.bottom - rect.bottom),
                Math.round(box.right - rect.right),
                css.fontFamily.split(",")[0],
                css.borderTopWidth,
                css.backgroundColor,
              ];
            });
            expect(metrics).toEqual([
              3,
              44,
              "Inter",
              "0px",
              "rgba(0, 0, 0, 0)",
            ]);
          }
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth),
          ).toBeLessThanOrEqual(width);
          const chart = page.locator('[data-shelf="trending"]');
          await expect(
            chart.getByRole("heading", { name: "Trending books" }),
          ).toBeVisible();
          expect((await chart.boundingBox())!.width).toBeCloseTo(
            (await page.locator(".discover-board").boundingBox())!.width,
            0,
          );
        }
        await page.getByRole("button", { name: "Move Genres down" }).click();
        const first = page.locator(".discover-module").first();
        await expect(first).toHaveAttribute("data-shelf", "shortcuts");
        await page.reload();
        await expect(first).toHaveAttribute("data-shelf", "shortcuts");
      }
      await expect(
        page.getByRole("region", { name: "Lists & series" }).getByRole("link"),
      ).toHaveCount(4);
      await expect(page.locator(".chart-issues img")).toHaveCount(3);
      await expect(page.locator(".chart-shows button")).toHaveCount(
        access ? 1 : 0,
      );
      for (const name of [
        "Magazines Science",
        ...(access ? ["Podcasts Arts & Culture"] : []),
      ]) {
        const tile = genres.getByRole("link", { name });
        await tile.scrollIntoViewIfNeeded();
        const covers = tile.locator(".nn-genre-cover");
        await expect(covers).toHaveCount(3);
        await expect
          .poll(() =>
            covers.evaluateAll((nodes) =>
              nodes.every((n) => (n as HTMLImageElement).naturalWidth > 0),
            ),
          )
          .toBe(true);
        const box = await covers.first().boundingBox();
        if (name.startsWith("Podcasts"))
          expect(box!.width).toBeCloseTo(box!.height, 0);
        else expect(box!.height).toBeGreaterThan(box!.width);
      }
      if (access) {
        await genres.getByRole("button", { name: "View all" }).click();
        await expect(
          genres.getByRole("link", { name: "Podcasts History" }),
        ).toBeVisible();
        await genres
          .getByRole("link", { name: "Podcasts Arts & Culture" })
          .click();
        await expect(
          page.getByRole("button", { name: "Arts & Culture" }),
        ).toHaveAttribute("aria-pressed", "true");
        await page.goBack();
      } else {
        await expect(genres.getByText("Podcasts")).toHaveCount(0);
        expect(requests.includes("/api/podcasts/discover")).toBe(false);
      }
      if (await genres.getByRole("button", { name: "View all" }).count())
        await genres.getByRole("button", { name: "View all" }).click();
      await genres
        .getByRole("link", { name: "Magazines Food & Drink" })
        .click();
      await expect(
        page.getByRole("combobox", { name: "Genre", exact: true }),
      ).toHaveValue("Food & Drink");
    },
  );

test("Loading covers give way to partial magazine results without warnings", async ({
  page,
}) => {
  let release!: () => void;
  const wait = new Promise<void>((done) => {
    release = done;
  });
  let finish!: () => void;
  const slow = new Promise<void>((done) => {
    finish = done;
  });
  await page.addInitScript(() =>
    localStorage.setItem("bookadarr:search-types:reader", '["magazines"]'),
  );
  await page.route("**/api/**", async (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === "/api/auth/me")
      return r.fulfill({
        json: {
          user: {
            id: "reader",
            role: "admin",
            display_name: "Reader",
            onboarding_status: "complete",
            permissions: [],
          },
          csrf_token: "test",
        },
      });
    if (path === "/api/setup/onboarding")
      return r.fulfill({ json: { status: "completed" } });
    if (path === "/api/requests")
      return r.fulfill({ json: { items: [], total: 0 } });
    if (path.endsWith("/catalogue/google")) {
      await wait;
      return r.fulfill({
        json: [{ title: "Ocean Monthly", url: "https://example.org/issue" }],
      });
    }
    if (path.endsWith("/catalogue/archive")) {
      await slow;
      return r.fulfill({ status: 503, json: { detail: "Unavailable" } });
    }
    if (path.includes("/search/releases/"))
      return r.fulfill({
        json: { items: [], warning: "Limited to four indexers per search." },
      });
    return r.fulfill({ json: [] });
  });
  await page.goto("/search?q=Ocean");
  await expect(
    page.getByRole("status", { name: "Loading results" }),
  ).toBeVisible();
  await expect(page.locator(".pending-cover span").first()).toHaveCSS(
    "animation-name",
    "none",
  );
  release();
  await expect(
    page.getByRole("button", { name: "View issues of Ocean Monthly" }),
  ).toBeVisible();
  await expect(page.locator(".pending-cover")).toHaveCount(5);
  finish();
  await expect(page.locator(".pending-cover")).toHaveCount(0);
  await expect(page.locator(".mag-lookup")).not.toContainText(
    /sources|retry|indexers/i,
  );
  await expect(
    page.getByRole("button", { name: "View issues of Ocean Monthly" }),
  ).toBeVisible();
});

for (const access of [true, false])
  test(
    "Unified search respects formats and podcast access: " + access,
    async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 780 });
      const requests: string[] = [];
      await page.route("**/api/**", (r) => {
        const url = new URL(r.request().url());
        const p = url.pathname;
        requests.push(p);
        const audio = url.searchParams.get("provider") === "audible";
        const provider = audio ? "audible" : "hardcover";
        const data: Record<string, unknown> = {
          "/api/auth/me": {
            user: {
              id: "reader",
              role: access ? "member" : "viewer",
              display_name: "Reader",
              onboarding_status: "complete",
              permissions: access
                ? [
                    "request_audio",
                    "auto_approve_audio",
                    "request_ebook",
                    "auto_approve_ebook",
                  ]
                : [],
              podcast_access: access,
            },
            csrf_token: "test",
          },
          "/api/setup/onboarding": { status: "completed" },
          "/api/requests": { items: [], total: 0 },
          "/api/catalog/works": { items: [], total: 0 },
          "/api/metadata/search": {
            provider,
            items: [
              {
                title: audio ? "Ocean recording" : "Ocean novel",
                authors: ["Mary"],
                provider,
                external_id: "12",
              },
            ],
            has_more: false,
          },
          "/api/magazines/search/catalogue/google": [
            { title: "Ocean Monthly", url: "https://example.org/issue" },
          ],
          "/api/podcasts/search": [
            { title: "Ocean podcast", feed_url: "https://example.org/feed" },
          ],
        };
        return r.fulfill({ json: data[p] ?? [] });
      });
      await page.goto("/search");
      const field = page.getByRole("combobox");
      await field.fill("Ocean");
      await field.press("Enter");
      for (const title of [
        "Ocean novel",
        "Ocean recording",
        "Ocean Monthly",
        ...(access ? ["Ocean podcast"] : []),
      ])
        await expect(
          page.getByText(title, { exact: true }).last(),
        ).toBeVisible();
      expect(requests.includes("/api/podcasts/search")).toBe(access);
      const ebooks = page.getByRole("region", { name: "Ebooks" });
      await expect(
        ebooks.locator(".cover-format .lucide-book-open"),
      ).toHaveCount(1);
      await expect(ebooks.locator(".lucide-headphones")).toHaveCount(0);
      await expect(ebooks.locator(".cover-quick-formats button")).toHaveCount(
        access ? 1 : 0,
      );
      const recording = page.locator(".recording-card");
      await expect(recording.locator(".lucide-book-open")).toHaveCount(0);
      await expect(recording.locator(".lucide-headphones")).toHaveCount(1);
      await expect(page.locator(".mag-cover .lucide-newspaper")).toHaveCount(1);
      await expect(page.locator(".show-art .lucide-podcast")).toHaveCount(
        access ? 1 : 0,
      );
      await expect(
        page.getByRole("button", { name: "Download Ocean recording" }),
      ).toHaveCount(access ? 1 : 0);
      for (const width of [360, 1366]) {
        await page.setViewportSize({ width, height: 780 });
        const covers = page.locator(
          ".combined-results .explore-books :is(.book-cover,.mag-cover,.podcast-art)",
        );
        await expect(covers).toHaveCount(access ? 4 : 3);
        const sizes = await covers.evaluateAll((nodes) =>
          nodes.map((node) => [node.clientWidth, node.clientHeight]),
        );
        for (const [w, h] of sizes) {
          expect(Math.abs(w - sizes[0][0])).toBeLessThanOrEqual(1);
          expect(Math.abs(h - sizes[0][1])).toBeLessThanOrEqual(1);
        }
        await page.screenshot({
          path: test.info().outputPath("results-" + width + ".png"),
          fullPage: true,
        });
      }
      await page.setViewportSize({ width: 360, height: 780 });
      expect(requests.some((p) => p.includes("/releases/"))).toBe(false);
      const toggle = page.locator(".search-types summary");
      await toggle.click();
      const boxes = page.locator(".search-types input:checked");
      await expect(boxes).toHaveCount(access ? 4 : 3);
      await page.getByRole("checkbox", { name: "Audiobooks" }).uncheck();
      await expect(page.getByText("Ocean recording")).toHaveCount(0);
      await page.reload();
      await toggle.click();
      await expect(boxes).toHaveCount(access ? 3 : 2);
      await expect(
        page.getByRole("checkbox", { name: "Audiobooks" }),
      ).not.toBeChecked();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(360);
    },
  );

test("Library searches owned media and Discover searches the catalogue", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const lookups: string[] = [];
  const shelfArt =
    "data:image/svg+xml," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="100"><rect width="80" height="100" fill="#a84832"/></svg>',
    );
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
        {
          id: "a",
          publication: "Airgun World",
          title: "1986-08",
          cover: shelfArt,
        },
        { id: "b", publication: "Airgun World", title: "1986-09" },
      ],
      "/api/magazines/categories": { Sport: ["Airgun World"] },
      "/api/magazines/classification": {},
      "/api/podcasts": {
        following: [
          {
            id: "1",
            title: "Harbour Notes",
            author: "Sam",
            artwork_url: shelfArt,
          },
        ],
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
  await expect(shelves.locator(".nn-genre-tile")).toHaveCount(8);
  await expect(
    shelves.locator('[aria-current="page"] .nn-genre-cover'),
  ).toBeVisible();
  await expect(shelves.locator(".show-stack img")).toHaveCount(1);
  expect(
    await shelves.evaluate((row) => row.scrollWidth > row.clientWidth),
  ).toBe(true);
  await page.setViewportSize({ width: 1366, height: 850 });
  await expect
    .poll(() =>
      shelves.evaluate(
        (row) => getComputedStyle(row).gridTemplateColumns.split(" ").length,
      ),
    )
    .toBe(4);
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(shelves.getByRole("link")).toHaveText([
    "All books",
    "Ebooks",
    "Audiobooks",
    "Magazines",
    "Podcasts",
    "Authors",
    "Series",
    "Calendar",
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
    .getByRole("navigation", { name: "Browse formats" })
    .getByRole("link", { name: "Magazines" })
    .click();
  await expect(page.getByLabel("Search magazines and issues")).toBeVisible();
  await expect(page.getByRole("button", { name: "Missing" })).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375);
});

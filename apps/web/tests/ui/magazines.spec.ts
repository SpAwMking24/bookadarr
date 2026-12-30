import { expect, test } from "../fixtures";
test.use({ serviceWorkers: "block", reducedMotion: "reduce" });
test("magazine pages use the built-in reader and resume locally", async ({
  page,
}) => {
  const calls: string[] = [];
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    calls.push(path);
    if (path.includes("/two/view/"))
      return route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><body style="margin:0"><img alt="Page" src="../pages/1">',
      });
    if (path.includes("/two/pages/"))
      return route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600"><rect width="400" height="600" fill="teal"/></svg>',
      });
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
      "/api/magazines/two/reader": {
        publication: "Beano",
        title: "Issue 12",
        pages: 3,
      },
      "/api/magazines": [
        { id: "two", publication: "Beano", title: "Issue 12" },
      ],
      "/api/magazines/categories": {},
      "/api/magazines/classification": {},
    };
    return route.fulfill({ json: data[path] ?? [] });
  });
  await page.goto("/read/magazine/two");
  await expect(page.locator("foliate-view")).toHaveCount(1);
  await expect(page.getByText("Page 1 of 3")).toBeVisible();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByText("Page 2 of 3")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Page 2 of 3")).toBeVisible();
  await page.getByRole("button", { name: "Appearance settings" }).click();
  await page.getByRole("button", { name: "Fit width" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Table of contents" }).click();
  await page.getByRole("button", { name: "Page 3", exact: true }).click();
  await expect(page.getByText("Page 3 of 3")).toBeVisible();
  // Pages are ordinary addresses, which the Android app keeps to itself.
  expect(page.frames().some((f) => f.url().endsWith("/two/view/3"))).toBe(true);
  expect(page.frames().some((f) => f.url().startsWith("blob:"))).toBe(false);
  await page.getByRole("link", { name: "Back to magazines" }).click();
  await expect(page.getByRole("heading", { name: "Beano" })).toBeVisible();
  await expect(page).toHaveURL(/discover\?view=magazines/);
  await page.getByRole("button", { name: "Saved", exact: true }).click();
  await expect(page).toHaveURL(/library\?view=magazines/);
  await page.getByRole("link", { name: "Open Beano Issue 12" }).click();
  await expect(page.getByText("Page 3 of 3")).toBeVisible();
  await page.getByRole("link", { name: "Back to magazines" }).click();
  await expect(page).toHaveURL(/library\?view=magazines/);
  await expect(page.getByRole("heading", { name: "Beano" })).toBeVisible();
  expect(calls.some((p) => p.includes("/reader/assets/"))).toBe(false);
});
test.describe("magazine page turns", () => {
  test.use({
    hasTouch: true,
    reducedMotion: "no-preference",
  });
  test("curl shows the next page and a swipe turns it", async ({ page }) => {
    await page.route("**/api/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.includes("/two/view/"))
        return route.fulfill({
          contentType: "text/html",
          body: '<!doctype html><body style="margin:0"><img alt="Page" src="../pages/1">',
        });
      if (path.includes("/two/pages/"))
        return route.fulfill({
          contentType: "image/svg+xml",
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600"><rect width="400" height="600" fill="teal"/></svg>',
        });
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
        "/api/magazines/two/reader": {
          publication: "Beano",
          title: "Issue 12",
          pages: 3,
        },
        "/api/magazines": [
          { id: "two", publication: "Beano", title: "Issue 12" },
        ],
        "/api/magazines/categories": {},
        "/api/magazines/classification": {},
      };
      return route.fulfill({ json: data[path] ?? [] });
    });
    await page.addInitScript(() =>
      localStorage.setItem(
        "bookadarr:ebook-reader-prefs:v1",
        JSON.stringify({ curl: true }),
      ),
    );
    await page.goto("/read/magazine/two");
    await page.locator(".opening-logo").click(); // skip the intro
    await expect(page.getByText("Page 1 of 3")).toBeVisible();

    const edge = await page
      .locator(".ebook-reader-curl-edge.next")
      .boundingBox();
    const y = edge!.y + edge!.height / 2;
    await page.mouse.move(edge!.x + edge!.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(edge!.x - 150, y, { steps: 8 });
    await expect(
      page.locator(".ebook-reader-curl-preview iframe"),
    ).toHaveAttribute("srcdoc", /two\/pages\/2/);
    await expect(
      page.locator(".ebook-reader-curl-ghost iframe"),
    ).toHaveAttribute("srcdoc", /two\/pages\/1/);
    await page.mouse.up();
    await expect(page.getByText("Page 2 of 3")).toBeVisible();
    await expect(page.locator(".ebook-reader-curl")).toHaveCount(0);

    const stage = await page.locator(".ebook-reader-canvas").boundingBox();
    const touch = await page.context().newCDPSession(page);
    const swipe = async (from: number, to: number) => {
      const at = (x: number) => [
        { x: stage!.x + stage!.width * x, y: stage!.y + stage!.height / 2 },
      ];
      await touch.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: at(from),
      });
      for (let i = 1; i <= 5; i++)
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: at(from + ((to - from) * i) / 5),
        });
      await touch.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
    };
    await swipe(0.7, 0.3);
    await expect(page.getByText("Page 3 of 3")).toBeVisible();
    // Nothing past the last page.
    await page.waitForTimeout(500);
    await swipe(0.7, 0.3);
    await page.waitForTimeout(500);
    await expect(page.getByText("Page 3 of 3")).toBeVisible();
    await swipe(0.3, 0.7);
    await expect(page.getByText("Page 2 of 3")).toBeVisible();
  });
});
test("genre shelves rank publications, expand independently and preserve filters", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route("**/api/**", (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname);
    const genres = ["Food & Drink", "Home & Garden"];
    const data: Record<string, unknown> = {
      "/api/auth/me": {
        user: {
          id: "reader",
          role: "admin",
          display_name: "Reader",
          onboarding_status: "complete",
          permissions: [],
        },
        csrf_token: "test",
      },
      "/api/setup/onboarding": { status: "completed" },
      "/api/requests": { items: [], total: 0 },
      "/api/magazines/discovery": genres,
      "/api/magazines/search/browse/archive/Food & Drink": [
        {
          name: "Kitchen",
          title: "Kitchen Issue 5",
          date: "2005",
          url: "https://archive.org/details/k5",
          cover: "https://archive.org/services/img/k5",
        },
      ],
      "/api/magazines/search/browse/google/Food & Drink": [
        {
          name: "kitchen",
          title: "Kitchen Issue 6",
          date: "2006",
          url: "https://books.google.com/books?id=k6",
          cover: "https://books.google.com/books/content?id=k6",
          sample: "k6",
        },
      ],
      "/api/magazines/categories": {},
      "/api/magazines/classification": {
        "Food & Drink 5": { country: "Canada" },
      },
      "/api/magazines/discovery/Food & Drink/11": [
        { label: "Previous", cover: "/old.jpg" },
      ],
    };
    for (const genre of genres)
      data["/api/magazines/discovery/" + genre] = Array.from(
        { length: 12 },
        (_, n) => ({
          id: String(n),
          name: genre + " " + n,
          rank: n === 11 ? 1 : 1000,
          label: "Latest",
          cover: "",
        }),
      );
    return route.fulfill({ json: data[path] ?? [] });
  });
  await page.goto("/magazines");
  const food = page.getByRole("region", { name: "Food & Drink" });
  const home = page.getByRole("region", { name: "Home & Garden" });
  await expect(food.getByRole("article")).toHaveCount(10);
  await expect(food.getByRole("article").first()).toContainText(
    "Food & Drink 11",
  );
  await food.getByRole("button", { name: "View all" }).click();
  await expect(food.getByRole("article")).toHaveCount(13);
  const kitchen = food.getByRole("button", { name: /View issues of kitchen/i });
  await expect(kitchen).toContainText("2006");
  await expect(kitchen.locator("img")).toHaveAttribute(
    "src",
    /cover-image\?size=320.*k6/,
  );
  await kitchen.click();
  await expect(
    page.getByRole("button", { name: /^Read sample of kitchen/i }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: /^Open kitchen/i }).last(),
  ).toHaveAttribute("href", "https://archive.org/details/k5");
  await page.getByRole("button", { name: "Back to genres" }).click();
  await expect(home.getByRole("article")).toHaveCount(10);
  await food
    .getByRole("button", { name: "View issues of Food & Drink 11" })
    .click();
  await expect(
    page.getByText("Previous", { exact: true }).last(),
  ).toBeVisible();
  // Undated covers are clickable too: they search every source.
  await page
    .getByRole("button", { name: "Find Food & Drink 11 Previous" })
    .click();
  await expect(page.getByLabel("Search magazines and issues")).toHaveValue(
    "Food & Drink 11 Previous",
  );
  await page.getByRole("button", { name: "Back to genres" }).click();
  await food.getByRole("button", { name: "Show less" }).click();
  await expect(food.getByRole("article")).toHaveCount(10);
  await page.getByLabel("Country", { exact: true }).selectOption("Canada");
  await expect(food.getByRole("article")).toHaveCount(1);
  await expect(food.getByRole("button", { name: "View all" })).toHaveCount(0);
  await expect(home).toHaveCount(0);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375);
});
for (const role of ["admin", "viewer"]) {
  test(role + " downloads a magazine from its shelf card", async ({ page }) => {
    const asked: unknown[] = [];
    let done = false;
    await page.route("**/api/**", (route) => {
      const url = new URL(route.request().url());
      const path = decodeURIComponent(url.pathname);
      if (path === "/api/magazines/search/download") {
        asked.push(route.request().postDataJSON());
        done = true;
        return route.fulfill({ json: { state: "saved" } });
      }
      const data: Record<string, unknown> = {
        "/api/auth/me": {
          user: {
            id: "reader",
            role,
            display_name: "Reader",
            onboarding_status: "complete",
            permissions: [],
          },
          csrf_token: "test",
        },
        "/api/setup/onboarding": { status: "completed" },
        "/api/requests": { items: [], total: 0 },
        "/api/magazines": done
          ? [{ id: "new", publication: "Kitchen", title: "2026-12" }]
          : [],
        "/api/magazines/categories": {},
        "/api/magazines/classification": {},
        "/api/magazines/discovery": ["Food"],
        "/api/magazines/discovery/Food": [
          { id: "1", name: "Kitchen", rank: 1, label: "Latest", cover: "" },
        ],
      };
      return route.fulfill({ json: data[path] ?? [] });
    });
    await page.goto("/magazines");
    await expect(page.getByRole("article")).toHaveCount(1);
    const button = page.getByRole("button", { name: "Download Kitchen" });
    await page.getByRole("article").hover();
    await expect(
      page.getByRole("button", { name: "Back issues of Kitchen" }),
    ).toBeVisible();
    if (role === "viewer") return await expect(button).toHaveCount(0);
    await button.click();
    // Once saved, the same button reads the issue in the built-in reader.
    await expect(
      page.getByRole("link", { name: "Read Kitchen" }),
    ).toHaveAttribute("href", "/read/magazine/new");
    expect(asked).toEqual([
      { publication: "Kitchen", title: "", identifier: "", genre: "Food" },
    ]);
    await page.getByRole("button", { name: "Back issues of Kitchen" }).click();
    await expect(page.getByRole("heading", { name: "Kitchen" })).toBeVisible();
  });
}
for (const role of ["admin", "viewer"]) {
  test(role + " magazine shelf, filters and access", async ({ page }, info) => {
    const item = {
      id: "one",
      publication: "HackSpace",
      title: "Issue 81",
      label: "August 2024",
    };
    const other = {
      id: "two",
      publication: "NASA Spinoff",
      title: "2026",
      label: "Annual edition",
    };
    let saved = false;
    let scanned = false;
    let torrent = false;
    let subscribed = false;
    const searches: string[] = [];
    await page.route("https://books.google.com/**", (route) =>
      route.fulfill({ body: "Sample" }),
    );
    await page.route("**/api/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/magazines/subscriptions/Example%20Monthly") {
        torrent =
          route.request().method() === "PUT" &&
          new URL(route.request().url()).searchParams.get("mode") === "latest";
        return route.fulfill({ status: 204 });
      }
      if (path === "/api/magazines/subscriptions/HackSpace") {
        subscribed = route.request().method() === "PUT";
        return route.fulfill({ status: 204 });
      }
      if (path === "/api/magazines/search/download") {
        const body = route.request().postDataJSON();
        if (body.identifier === "hs16") scanned = true;
        else saved = body.title === "Issue 81";
        return route.fulfill({ json: { state: "saved" } });
      }
      // Opening a title loads its back issues; only typed searches are counted.
      if (
        path.includes("/magazines/search/") &&
        !path.includes("/search/issues/") &&
        !path.endsWith("/search/cover")
      )
        searches.push(path);
      const data: Record<string, unknown> = {
        "/api/auth/me": {
          user: {
            id: "reader",
            role,
            display_name: "Reader",
            onboarding_status: "complete",
            permissions: [],
          },
          csrf_token: "test",
        },
        "/api/setup/onboarding": { status: "completed" },
        "/api/requests": { items: [], total: 0 },
        "/api/magazines": [
          ...(saved ? [item] : []),
          other,
          ...(scanned
            ? [
                {
                  id: "hs16",
                  publication: "HackSpace",
                  title: "2019-03",
                },
              ]
            : []),
        ],
        "/api/magazines/classification": {
          HackSpace: { country: "United Kingdom" },
          "NASA Spinoff": { country: "United States" },
          Beano: { country: "United Kingdom" },
        },
        "/api/magazines/categories": {
          Technology: ["HackSpace", "Paged Out!"],
          Science: ["NASA Spinoff", "The Earth Observer"],
          Comics: ["Beano"],
        },
        "/api/magazines/archive/Beano": [
          {
            id: "comic",
            publication: "Beano",
            title: "2026-12-12",
            label: "12/12/2026",
            indexed: true,
          },
        ],
        "/api/downloaders": [
          {
            id: "client",
            name: "qBittorrent",
            enabled: true,
            kind: "qbittorrent",
          },
        ],
        "/api/magazines/subscriptions": torrent
          ? [
              {
                publication: "Example Monthly",
                source: "prowlarr",
                status: "Queued · Issue 20",
              },
            ]
          : subscribed
            ? [
                {
                  publication: "HackSpace",
                  checked_at: null,
                  error: "Waiting for Prowlarr's search budget.",
                },
              ]
            : [],
        "/api/magazines/search/issues/HackSpace": [
          {
            title: "Mar 2019 · Issue 16",
            date: "2019-03",
            year: 2019,
            publisher: "",
            description: "",
            cover: "",
            url: "https://archive.org/details/hs16",
            sample: null,
          },
        ],
        "/api/magazines/archive/HackSpace": [
          { ...item, id: "early", title: "Issue 9", label: "July 2017" },
          item,
        ],
        "/api/magazines/archive/NASA%20Spinoff": [other],
        "/api/magazines/search/catalogue/google": [
          {
            title: "Science Weekly",
            date: "2024",
            publisher: "Test Press",
            sample: "abc123",
            description: "Inside this issue",
            url: "https://books.google.com/books?id=abc123",
          },
        ],
        "/api/magazines/search/catalogue/archive": [
          {
            title: "Science Archives",
            date: "1997",
            url: "https://archive.org/details/test",
          },
        ],
        "/api/magazines/search/releases/prowlarr": {
          items: [
            {
              title: "Science Weekly 2024",
              source: "Prowlarr",
              size: 2048576,
            },
          ],
        },
        "/api/magazines/search/releases/slskd": {
          items: [
            {
              title: "Science Weekly 2024.pdf",
              source: "Soulseek",
              size: 2048576,
            },
          ],
        },
      };
      return route.fulfill({ json: data[path] ?? [] });
    });
    await page.goto("/magazines");
    await expect(page.getByRole("article")).toHaveCount(3);
    await page.screenshot({ path: info.outputPath("desktop.png") });
    const open = (name: string) =>
      page.getByRole("button", { name: "View issues of " + name });
    const back = () =>
      page.getByRole("button", { name: "Back to genres" }).click();
    await expect(open("HackSpace")).toContainText("August 2024");
    await expect(page.getByText("July 2017")).toHaveCount(0);
    const add = page.getByRole("button", {
      name: "Follow magazine",
      exact: true,
    });
    const finish = async () => {
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "Continue" }).click();
      await expect(
        dialog.getByRole("radio", { name: "Latest and future issues" }),
      ).toBeChecked();
      await dialog.getByRole("button", { name: "Review" }).click();
      await dialog
        .getByRole("button", { name: "Follow magazine", exact: true })
        .click();
    };
    if (role === "admin") {
      await add.click();
      await page.getByLabel("Magazine title").fill("Example Monthly");
      await finish();
      await expect(page.getByText(/Queued · Issue 20/)).toBeVisible();
      await page
        .getByRole("button", { name: "Unfollow Example Monthly" })
        .click();
      await expect(page.getByText(/Queued · Issue 20/)).toHaveCount(0);
      await back();
    } else await expect(add).toHaveCount(0);
    await page.setViewportSize({ width: 375, height: 812 });
    await page.screenshot({ path: info.outputPath("phone.png") });
    await page
      .getByLabel("Country", { exact: true })
      .selectOption("United States");
    await expect(open("HackSpace")).toHaveCount(0);
    await expect(open("NASA Spinoff")).toBeVisible();
    await page.getByLabel("Genre", { exact: true }).selectOption("Comics");
    await expect(open("Beano")).toHaveCount(0);
    await page
      .getByLabel("Country", { exact: true })
      .selectOption("United Kingdom");
    await expect(open("Beano")).toBeVisible();
    await expect(page.getByRole("article")).toHaveCount(1);
    await page.getByLabel("Country", { exact: true }).selectOption("");
    await page.getByLabel("Genre", { exact: true }).selectOption("Science");
    await expect(page.getByRole("article")).toHaveCount(1);
    await open("NASA Spinoff").click();
    await expect(
      page.getByRole("link", { name: "Read NASA Spinoff 2026" }),
    ).toHaveAttribute("href", "/read/magazine/two");
    await back();
    await page.getByLabel("Genre", { exact: true }).selectOption("");
    await open("HackSpace").click();
    await expect(page.getByText("July 2017").last()).toBeVisible();
    const back16 = page.getByRole("region", { name: "Back issues" });
    await expect(back16).toContainText("Mar 2019 · Issue 16");
    if (role === "admin") {
      await back16.getByRole("button", { name: /^Download / }).click();
      await expect(
        back16.getByRole("link", { name: /^Read / }),
      ).toHaveAttribute("href", "/read/magazine/hs16");
    } else
      await expect(
        back16.getByRole("button", { name: /^Download / }),
      ).toHaveCount(0);
    await expect(page.getByRole("article").first()).toContainText("Issue 81");
    const follow = page.getByRole("button", { name: "Follow", exact: true });
    if (role === "admin") {
      await follow.click();
      await finish();
      await expect(
        page.getByText(/Bookadarr will retry automatically/),
      ).toBeVisible();
      await expect(page.getByText(/prowlarr/i)).toHaveCount(0);
      await page.getByRole("button", { name: "Unfollow HackSpace" }).click();
      await expect(follow).toBeVisible();
    } else await expect(follow).toHaveCount(0);
    await back();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(375);
    await page.getByLabel("Search magazines and issues").fill("August");
    await expect(page.getByRole("article")).toHaveCount(1);
    // Typing alone asks every source; there is no extra button.
    await expect.poll(() => searches.length).toBe(role === "admin" ? 4 : 2);
    await expect(
      page.getByRole("button", { name: "Search all sources" }),
    ).toHaveCount(0);
    searches.length = 0;
    const search = page.getByLabel("Search magazines and issues");
    await search.fill("Science");
    await search.press("Enter");
    // One search asks every source and files the results under genres,
    // in the same cards as the shelves.
    const results = page.getByRole("region", { name: "Science results" });
    await expect(results).toContainText("Science Archives");
    await expect(results).toContainText("Science Weekly");
    // The same issue offered by several sources is one card.
    await expect(results.getByRole("article")).toHaveCount(2);
    expect(searches).toHaveLength(role === "admin" ? 4 : 2);
    await expect(
      page.getByRole("heading", { name: /Google|Soulseek/ }),
    ).toHaveCount(0);
    await expect(
      results.getByRole("button", { name: /^Download / }),
    ).toHaveCount(role === "admin" ? 2 : 0);
    // Titles missing any of the words are left out.
    await search.fill("Science Weekly");
    await search.press("Enter");
    await expect(results.getByRole("article")).toHaveCount(1);
    await expect(results).not.toContainText("Science Archives");
    await expect(page.getByText(/prowlarr/i)).toHaveCount(0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(375);
    await page.screenshot({
      path: info.outputPath("search.png"),
      fullPage: true,
    });
    await page.getByLabel("Search magazines and issues").clear();
    await page.getByRole("button", { name: "Missing", exact: true }).click();
    await expect(page.getByRole("article")).toHaveCount(2);
    await expect(open("Beano")).toBeVisible();
    await expect(open("HackSpace")).toBeVisible();
    await open("HackSpace").click();
    const button = page
      .getByRole("button", { name: /^Download HackSpace/ })
      .first();
    if (role === "admin") {
      await button.click();
      await expect(
        page.getByRole("link", { name: "Read HackSpace Issue 81" }),
      ).toBeVisible();
    } else await expect(button).toHaveCount(0);
    await back();
    await page.getByRole("button", { name: "Saved", exact: true }).click();
    await expect(page.getByRole("article")).toHaveCount(
      role === "admin" ? 2 : 1,
    );
  });
}

test("a newsstand cover downloads its issue and then opens it", async ({
  page,
}) => {
  const asked: { title: string }[] = [];
  await page.route("**/api/**", (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname);
    if (path === "/api/magazines/search/download") {
      asked.push(route.request().postDataJSON());
      return route.fulfill({ json: { state: "saved" } });
    }
    const data: Record<string, unknown> = {
      "/api/auth/me": {
        user: {
          id: "reader",
          role: "admin",
          display_name: "Reader",
          onboarding_status: "complete",
          permissions: [],
        },
        csrf_token: "test",
      },
      "/api/setup/onboarding": { status: "completed" },
      "/api/requests": { items: [], total: 0 },
      "/api/magazines": asked.length
        ? [{ id: "jan", publication: "Airgun World", title: "2027-01" }]
        : [],
      "/api/magazines/subscriptions": asked.length
        ? [
            {
              publication: "Airgun World",
              error: "This issue is no longer available.",
              wanted: ["2027-02"],
              issues: [
                { id: "feb", publication: "Airgun World", title: "2027-02" },
              ],
            },
          ]
        : [],
      "/api/magazines/categories": {},
      "/api/magazines/classification": {},
      "/api/magazines/discovery": ["Sport"],
      "/api/magazines/discovery/Sport": [
        {
          id: "1",
          name: "Airgun World",
          rank: 1,
          label: "JAN 27",
          cover: "/a.jpg",
        },
      ],
    };
    return route.fulfill({ json: data[path] ?? [] });
  });
  await page.goto("/magazines");
  await page
    .getByRole("button", { name: "View issues of Airgun World" })
    .click();
  // Click the cover itself, clear of the round button in its middle.
  await page
    .getByRole("button", { name: "Get Airgun World JAN 27" })
    .click({ position: { x: 20, y: 20 } });
  await expect(
    page.getByRole("link", { name: "Open Airgun World JAN 27" }),
  ).toHaveAttribute("href", "/read/magazine/jan");
  expect(asked.map((body) => body.title)).toEqual(["2027-01"]);
  await expect(
    page.getByText("Last search found no matching download."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Back to genres" }).click();
  await page.getByRole("button", { name: "Saved", exact: true }).click();
  const card = page
    .locator("article")
    .filter({ hasText: "Airgun World" })
    .first();
  await expect(card).toContainText("2027-01");
  await expect(card).not.toContainText(
    /2027-02|no longer available|last search/i,
  );
  await expect(
    card.getByRole("link", { name: "Read Airgun World" }),
  ).toHaveAttribute("href", "/read/magazine/jan");
});
test("a queued issue shows the ebook animation and is listed in Downloads", async ({
  page,
}, info) => {
  let queued = false;
  let searched = false;
  await page.route("**/api/**", (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname);
    if (path === "/api/magazines/search/download") {
      queued = true;
      return route.fulfill({ json: { state: "queued" } });
    }
    const data: Record<string, unknown> = {
      "/api/auth/me": {
        user: {
          id: "reader",
          role: "admin",
          display_name: "Reader",
          onboarding_status: "complete",
          permissions: [],
        },
        csrf_token: "test",
      },
      "/api/setup/onboarding": { status: "completed" },
      "/api/requests": { items: [], total: 0 },
      "/api/magazines": [],
      "/api/magazines/categories": {},
      "/api/magazines/classification": {},
      "/api/magazines/discovery": ["Sport"],
      "/api/magazines/discovery/Sport": [
        { id: "1", name: "Airgun World", rank: 1, label: "JAN 27", cover: "" },
      ],
      "/api/magazines/subscriptions": queued
        ? [
            {
              publication: "Airgun World",
              wanted: ["2027-01"],
              status: searched ? "2027-01 · Downloading · 40%" : null,
            },
          ]
        : [],
      "/api/magazines/downloads": [
        {
          publication: "Airgun World",
          title: "2027-01",
          state: "downloading",
          progress: 0.4,
          date: "2026-12-29T10:00:00Z",
          message: null,
          id: null,
          date: null,
        },
        {
          publication: "Amiga Format",
          title: "Issue 1",
          date: "2026-12-29T10:00:00Z",
          state: "failed",
          progress: null,
          message: "Soulseek is busy with another search.",
        },
      ],
    };
    return route.fulfill({ json: data[path] ?? [] });
  });
  await page.goto("/magazines");
  await page
    .getByRole("button", { name: "View issues of Airgun World" })
    .click();
  await page
    .getByRole("button", { name: "Get Airgun World JAN 27" })
    .click({ position: { x: 20, y: 20 } });
  await expect(page.locator(".cover-download-waiting").first()).toBeVisible();
  await page.screenshot({ path: info.outputPath("waiting.png") });
  searched = true;
  await expect(page.locator(".cover-water-pct").first()).toHaveText("40%", {
    timeout: 10000,
  });
  await page.screenshot({ path: info.outputPath("filling.png") });
  await page.goto("/requests");
  const list = page.getByRole("rowgroup", { name: "Magazine downloads" });
  await expect(list).toContainText("40%");
  await expect(list).toContainText("Magazine");
  await expect(list).toContainText("Queued");
  await expect(list).not.toContainText(/soulseek|in library/i);
  await expect(page.getByRole("table")).toHaveCount(1);
  await expect(
    list.getByRole("button", { name: "Cancel request" }),
  ).toHaveCount(2);
  await page.screenshot({ path: info.outputPath("downloads.png") });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.screenshot({ path: info.outputPath("downloads-phone.png") });
  await page.getByLabel("Filter by format").selectOption("Magazine");
  await page.getByLabel("Filter by status").selectOption("Queued");
  await expect(list).toContainText("Amiga Format");
  await expect(list).not.toContainText("Airgun World");
  await expect(page.getByLabel("Filter by date added")).toBeInViewport();
});

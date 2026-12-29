import { expect, test } from "../fixtures";
test.use({ serviceWorkers: "block", reducedMotion: "reduce" });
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
          new URL(route.request().url()).searchParams.get("downloader") ===
            "client";
        return route.fulfill({ status: 204 });
      }
      if (path === "/api/magazines/subscriptions/HackSpace") {
        subscribed = route.request().method() === "PUT";
        return route.fulfill({ status: 204 });
      }
      if (path.includes("/magazines/search/")) searches.push(path);
      if (
        path === "/api/magazines/archive/HackSpace/one" &&
        route.request().method() === "POST"
      ) {
        saved = true;
        return route.fulfill({ status: 204 });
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
        "/api/magazines": saved ? [item, other] : [other],
        "/api/magazines/categories": {
          Technology: ["HackSpace", "Paged Out!"],
          Science: ["NASA Spinoff", "The Earth Observer"],
        },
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
            ? [{ publication: "HackSpace", checked_at: null, error: null }]
            : [],
        "/api/magazines/archive/HackSpace": [item],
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
              source: "Magazines",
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
    await expect(page.getByRole("article")).toHaveCount(2);
    await page.screenshot({ path: info.outputPath("desktop.png") });
    const add = page.getByRole("button", { name: "Subscribe via Prowlarr" });
    if (role === "admin") {
      await add.click();
      await page.getByLabel("Magazine title").fill("Example Monthly");
      await page
        .getByRole("button", { name: "Subscribe", exact: true })
        .click();
      await expect(page.getByText(/Queued · Issue 20/)).toBeVisible();
      await page
        .getByRole("button", { name: "Unsubscribe from Example Monthly" })
        .click();
      await expect(page.getByText(/Queued · Issue 20/)).toHaveCount(0);
    } else await expect(add).toHaveCount(0);
    await page.setViewportSize({ width: 375, height: 812 });
    await expect(
      page.getByRole("link", { name: "Read", exact: true }),
    ).toHaveAttribute("href", "/api/magazines/two/file");
    await page.screenshot({ path: info.outputPath("phone.png") });
    await page.getByLabel("Category", { exact: true }).selectOption("Science");
    await expect(page.getByRole("article")).toHaveCount(1);
    await expect(
      page.getByRole("heading", { name: /NASA Spinoff/ }),
    ).toBeVisible();
    await page
      .getByLabel("Publication", { exact: true })
      .selectOption("NASA Spinoff");
    await page
      .getByLabel("Category", { exact: true })
      .selectOption("Technology");
    await expect(page.getByLabel("Publication", { exact: true })).toHaveValue(
      "",
    );
    await expect(
      page.getByRole("heading", { name: /HackSpace/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: /NASA Spinoff/ }),
    ).toHaveCount(0);
    await page.getByLabel("Category", { exact: true }).selectOption("");
    const follow = page.getByRole("button", {
      name: "Subscribe to HackSpace",
      exact: true,
    });
    if (role === "admin") {
      await follow.click();
      await expect(page.getByText(/Checking latest issue/)).toBeVisible();
      await page
        .getByRole("button", { name: "Unsubscribe from HackSpace" })
        .click();
      await expect(follow).toBeVisible();
      expect(subscribed).toBe(false);
    } else await expect(follow).toHaveCount(0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(375);
    await page.getByLabel("Search magazines and issues").fill("August");
    await expect(page.getByRole("article")).toHaveCount(1);
    expect(searches).toEqual([]);
    const search = page.getByLabel("Search magazines and issues");
    await search.fill("Science");
    await search.press("Enter");
    await expect(page.getByText("Science Archives")).toBeVisible();
    await page.getByRole("button", { name: "Read sample" }).click();
    await expect(
      page.getByRole("dialog", { name: "Sample of Science Weekly" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Close sample" }).click();
    expect(searches).toHaveLength(2);
    if (role === "admin") {
      await page.getByRole("button", { name: "Find releases" }).first().click();
      await expect(page.getByText("Science Weekly 2024.pdf")).toBeVisible();
      await expect(
        page.getByText("Science Weekly 2024", { exact: true }),
      ).toBeVisible();
    } else {
      await expect(page.getByText("Find releases")).toHaveCount(0);
      await expect(page.getByText("Search Prowlarr & Soulseek")).toHaveCount(0);
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(375);
    await page.screenshot({
      path: info.outputPath("search.png"),
      fullPage: true,
    });
    await page.getByLabel("Search magazines and issues").clear();
    await page.getByRole("button", { name: "Missing", exact: true }).click();
    await expect(page.getByRole("article")).toHaveCount(1);
    const button = page.getByRole("button", { name: "Save issue" });
    if (role === "admin") {
      await button.click();
      await expect(page.getByText("No matching issues")).toBeVisible();
    } else await expect(button).toHaveCount(0);
    await page.getByRole("button", { name: "Saved", exact: true }).click();
    await expect(
      page.getByRole("link", { name: "Read", exact: true }),
    ).toHaveCount(role === "admin" ? 2 : 1);
  });
}

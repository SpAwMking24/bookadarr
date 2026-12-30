import { test, expect } from "../fixtures";
test.use({ serviceWorkers: "block", viewport: { width: 1440, height: 960 } });
test("illustrations, custom icons, settings search and setup review", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let step = 0,
    status = "completed",
    configured = true;
  await page.addInitScript(() => {
    if (location.protocol.startsWith("http"))
      sessionStorage.setItem("bookadarr:opened", "1");
  });
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    let json: unknown = [];
    if (path === "/api/auth/me")
      json = {
        user: {
          role: "admin",
          id: "demo",
          display_name: "Reader",
          permissions: [],
          onboarding_status: "completed",
        },
        csrf_token: "demo",
      };
    if (path === "/api/setup/onboarding") {
      if (route.request().method() === "PUT") {
        step = route.request().postDataJSON().step;
        status = "pending";
      }
      json = { status, step, skipped: [] };
    }
    const client = {
      enabled: true,
      status: "connected",
      name: "Downloads",
      kind: "qbittorrent",
      id: "demo",
      base_url: "http://downloads:8080",
      mappings: [],
      mappings_current: true,
      has_credentials: true,
    };
    const source = {
      enabled: true,
      name: "Search",
      status: "connected",
      configured: true,
      base_url: "http://search:9696",
      has_api_key: true,
    };
    const destinations = configured
      ? [
          { enabled: true, medium: "ebook", local_path: "/data/ebooks" },
          { enabled: true, medium: "audio", local_path: "/data/audiobooks" },
        ]
      : [];
    if (path === "/api/integrations/library-folders")
      json = configured
        ? { magazine: "/data/magazines/shared", podcast: "/data/podcasts" }
        : {};
    if (path === "/api/setup/readiness")
      json = {
        destinations: destinations.map((d) => ({
          ...d,
          configured: true,
          publication_available: true,
        })),
        download_dispatch_enabled: true,
        downloaders: configured ? [client] : [],
        sources: configured ? [source] : [],
        libraries: [],
      };
    if (path === "/api/organization/destinations") json = destinations;
    if (path === "/api/organization/library-folders/browse")
      json = {
        directories: route.request().url().includes("?")
          ? ["/data/audiobooks", "/data/ebooks"]
          : ["/data"],
      };
    if (path === "/api/downloaders") json = configured ? [client] : [];
    if (path === "/api/sources/prowlarr/connection")
      json = {
        excluded_indexers: [],
        ...(configured ? source : { enabled: false, configured: false }),
      };
    if (path.startsWith("/api/acquisition/preferences"))
      json = { effective: {}, overrides: {}, inherited: {} };
    if (path === "/api/metadata/preferences")
      json = { providers: [], languages: [] };
    if (path === "/api/application/release")
      json = {
        installed_version: "1.1.4-dev.117+demo",
        latest_version: "Build 117",
        status: "checked",
        update_available: false,
        updater_ready: false,
        install_status: "idle",
      };
    if (path === "/api/requests") json = { items: [], total: 0 };
    return route.fulfill({ json });
  });
  const out = process.env.STUDIO_DIR;
  await page.goto("/settings#display");
  await page.getByRole("heading", { name: "General", exact: true }).waitFor();
  if (out) await page.screenshot({ path: out + "/15-general.png" });
  await expect(page.locator(".scene-grid")).toHaveCount(0);
  await page.getByRole("link", { name: "Appearance", exact: true }).click();
  const tabs = page.getByRole("navigation", { name: "Appearance sections" });
  const grid = page.locator(".scene-grid");
  await expect(grid.locator("button")).toHaveCount(20);
  await expect(grid.locator("img").first()).toHaveAttribute(
    "src",
    "/assets/themes/0.webp",
  );
  await grid.getByText("Nature").click();
  await expect(page.locator("html")).toHaveAttribute("data-palette", "nature");
  await expect
    .poll(() =>
      grid
        .locator("img")
        .evaluateAll((imgs) =>
          imgs.every((i) => (i as HTMLImageElement).naturalWidth > 0),
        ),
    )
    .toBeTruthy();
  const checkRow = async () =>
    expect(
      await tabs
        .locator("a")
        .evaluateAll(
          (links) =>
            new Set(links.map((a) => a.getBoundingClientRect().top)).size,
        ),
    ).toBe(1);
  await checkRow();
  if (out) await page.screenshot({ path: out + "/themes.png" });
  await tabs.getByText("Custom").click();
  await page.getByText("Edit colours & icons").click();
  if (out) await page.screenshot({ path: out + "/custom.png", fullPage: true });
  await page.getByLabel("Library icon").selectOption("Coffee");
  await page.getByRole("button", { name: "Save theme" }).click();
  await page.reload();
  await expect(tabs.getByText("Custom")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(
    page.locator('#main-navigation a[data-label="Library"] svg'),
  ).toHaveClass(/coffee/);
  await page.locator(".skin-file input").setInputFiles({
    name: "invalid.json",
    mimeType: "application/json",
    buffer: Buffer.from("{}"),
  });
  await expect(page.getByText(/Invalid theme/)).toBeVisible();
  const dl = page.waitForEvent("download");
  await page.getByText("Download template").click();
  const file = await (await dl).path();
  await page.locator(".skin-file input").setInputFiles(file!);
  await expect(page.getByText(/Preview loaded/)).toBeVisible();
  await page.getByRole("button", { name: "Save theme" }).click();
  if (out)
    for (const name of ["Layout", "Sidebar"]) {
      await tabs.getByText(name).click();
      await page.screenshot({
        path: out + "/" + name.toLowerCase() + ".png",
        fullPage: true,
      });
    }
  await page.setViewportSize({ width: 390, height: 844 });
  await checkRow();
  for (const name of ["Layout", "Sidebar", "Themes"]) {
    await tabs.getByText(name).click();
    await expect(tabs.getByText(name)).toHaveAttribute("aria-current", "page");
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(390);
  }
  await expect(grid).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  expect(
    await page
      .locator("#main-navigation")
      .evaluate((n) => n.scrollWidth <= n.clientWidth),
  ).toBe(true);
  if (out) await page.screenshot({ path: out + "/themes-phone.png" });
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.goto("/settings");
  await page.getByLabel("Search settings").fill("icons sidebar");
  await expect(
    page
      .getByRole("navigation", { name: "Settings categories" })
      .getByRole("link"),
  ).toHaveCount(1);
  await page.getByLabel("Search settings").fill("");
  await page.getByText("Review setup", { exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Ready to go" }),
  ).toBeVisible();
  if (out) {
    await page.screenshot({ path: out + "/10-ready.png" });
    for (const [i, name] of [
      "02-library-folders",
      "03-folders-saved",
      "04-download-client",
      "05-client-connected",
      "06-prowlarr",
      "07-prowlarr-connected",
      "08-metadata",
      "09-reading-accounts",
    ].entries()) {
      configured = i % 2 === 1 || i >= 6;
      status = "pending";
      step = i < 6 ? Math.floor(i / 2) : i - 3;
      await page.reload();
      await page.locator(".onboarding-card").waitFor();
      await page.waitForTimeout(650);
      await expect(page.locator(".onboarding-card")).toBeVisible();
      if (i < 2) {
        await expect(page.locator("#folder-magazine")).toHaveValue(
          i ? "/data/magazines/shared" : "",
        );
        await expect(page.locator("#folder-podcast")).toHaveValue(
          i ? "/data/podcasts" : "",
        );
        await expect(
          page.locator(".library-folder-field .success"),
        ).toHaveCount(i ? 4 : 0);
      }
      if (i === 4)
        await page.locator(".source-connection > summary").nth(1).click();
      await page.screenshot({ path: out + "/" + name + ".png" });
    }
  }
  if (out) {
    await page.route("**/api/auth/me", (r) =>
      r.fulfill({ status: 401, json: {} }),
    );
    await page.route("**/api/auth/setup", (r) =>
      r.fulfill({ json: { needs_setup: true } }),
    );
    await page.goto("/");
    await page
      .getByText("Set up your library", { exact: true })
      .first()
      .waitFor();
    await page.screenshot({ path: out + "/01-create-account.png" });
  }
  expect(errors).toEqual([]);
});

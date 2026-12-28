import { expect, test } from "../fixtures";
test.use({ serviceWorkers: "block", reducedMotion: "reduce" });

test("Settings search and section layouts on desktop and phone", async ({
  page,
}, info) => {
  const profile = {
    layout: "conventional",
    rename_files: true,
    audio_folder: "{author}/{title}",
    ebook_folder: "{author}/{title}",
    audio_filename: "{title}",
    ebook_filename: "{title}",
  };
  const empty = { items: [], total: 0 };
  const responses: Record<string, unknown> = {
    "/api/auth/me": {
      user: {
        id: "admin",
        display_name: "Reader",
        role: "admin",
        permissions: [],
        onboarding_status: "complete",
      },
      csrf_token: "test",
    },
    "/api/setup/onboarding": { status: "completed" },
    "/api/requests": empty,
    "/api/organization/library-folders/browse": { directories: [] },
    "/api/sources/prowlarr/connection": {
      excluded_indexers: [],
      enabled: false,
    },
    "/api/reading-apps": {
      kindle_email: "",
      mail: {
        host: "",
        port: 587,
        security: "starttls",
        username: "",
        sender: "",
        password_saved: false,
      },
    },
    "/api/metadata/account": {
      status: "not-configured",
      configured: false,
      enabled: false,
    },
    "/api/lists/page": empty,
    "/api/notifications": {
      allowed_events: [],
      channels: [],
      member_events: [],
    },
    "/api/activity/page": { ...empty, statuses: [], kinds: [] },
    "/api/organization/settings": { profile, revision: "1" },
    "/api/organization/defaults": profile,
    "/api/organization/preview": empty,
    "/api/acquisition/preferences/personal": {
      revision: "1",
      overrides: {},
      inherited: {},
      inherited_origins: {},
      effective: {},
    },
    "/api/acquisition/capacity": {
      limits: { minimum_free_bytes: 0, minimum_free_percent: 5 },
      revision: "1",
    },
  };
  await page.route("**/api/**", (route) =>
    route.fulfill({
      json: responses[new URL(route.request().url()).pathname] ?? [],
    }),
  );
  await page.goto("/settings");
  const search = page.getByLabel("Search settings", { exact: true });
  await search.fill("qbittorrent");
  const menu = page.getByRole("navigation", { name: "Settings categories" });
  await expect(menu.getByRole("link")).toHaveCount(1);
  await menu.getByText("Download clients").click();
  await expect(search).toHaveValue("");
  for (const id of [
    "downloaders",
    "display",
    "notifications",
    "reading",
    "reading-apps",
    "libraries",
    "catalog",
    "naming",
    "sources",
    "preferences",
    "logs",
  ]) {
    await page.setViewportSize({ width: 1366, height: 900 });
    await menu.locator('a[href$="#' + id + '"]').click();
    const body = page.locator("#" + id + " .settings-section-body");
    await expect(body).toBeVisible();
    await expect(body.locator(".loading")).toHaveCount(0);
    await expect(body).not.toBeEmpty();
    await expect(body.locator(".notice.error")).toHaveCount(0);
    for (const width of [1366, 375]) {
      await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
      await expect(body).toBeVisible();
      expect
        .soft(
          await page.evaluate(() => document.documentElement.scrollWidth),
          id,
        )
        .toBeLessThanOrEqual(width);
      await page.screenshot({
        path: info.outputPath(id + "-" + width + ".png"),
      });
    }
  }
});

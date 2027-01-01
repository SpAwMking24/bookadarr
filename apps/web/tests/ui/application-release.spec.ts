import { expect, test } from "../fixtures";

// Keep the offline worker from intercepting the mocked release endpoints.
test.use({ serviceWorkers: "block" });

test("GitHub cooldown retries automatically without installing", async ({
  page,
}) => {
  let reads = 0;
  let writes = 0;
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/me")
      return route.fulfill({
        json: {
          user: {
            id: "admin",
            role: "admin",
            permissions: [],
            display_name: "Admin",
            onboarding_status: "complete",
          },
          csrf_token: "test",
        },
      });
    if (path === "/api/setup/onboarding")
      return route.fulfill({ json: { status: "completed" } });
    if (path === "/api/application/release") {
      const limited = ++reads === 1;
      return route.fulfill({
        json: {
          installed_version: "1.1.4-dev.140+1a7952f8e4d7",
          updater_ready: true,
          install_status: "idle",
          status: limited ? "rate-limited" : "checked",
          retry_at: limited ? Math.floor(Date.now() / 1000) + 4 : null,
          latest_version: limited ? null : "Build 141",
          update_available: !limited,
        },
      });
    }
    if (
      path.startsWith("/api/application/") &&
      route.request().method() !== "GET"
    )
      writes++;
    return route.fulfill({ json: [] });
  });
  await page.goto("/settings#updates");
  const feedback = page.locator(".update-result");
  await expect(feedback).toContainText(
    "GitHub has temporarily paused update checks",
  );
  await expect(feedback).toContainText("Bookadarr will check again at");
  await expect(
    page.getByRole("button", { name: "Retry scheduled" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Install Build 141" }),
  ).toBeVisible({ timeout: 12000 });
  expect(writes).toBe(0);
});

test("main builds: manual check and confirmed admin update", async ({
  page,
}) => {
  let installs = 0;
  let checks = 0;
  const release = {
    installed_version: "1.1.4-dev.117+c57cf1622614",
    status: "checked",
    checked_at: 1798642800,
    latest_version: "Build 117",
    update_available: false,
    updater_ready: false,
    install_status: "idle",
  };
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/me")
      return route.fulfill({
        json: {
          user: {
            id: "admin",
            role: "admin",
            permissions: [],
            display_name: "Admin",
            onboarding_status: "complete",
          },
          csrf_token: "test",
        },
      });
    if (path === "/api/setup/onboarding")
      return route.fulfill({ json: { status: "completed" } });
    if (path === "/api/application/check") {
      checks++;
      if (checks === 1) release.checked_at += 60;
      if (checks <= 2) return route.fulfill({ json: release });
      if (checks === 3)
        return route.fulfill({ json: { ...release, status: "unavailable" } });
      if (checks === 4) return route.abort();
      release.checked_at += 60;
      release.latest_version = "Build 118";
      release.update_available = true;
    }
    if (path === "/api/application/update-log") {
      return route.fulfill({
        json: !installs
          ? []
          : release.install_status === "pending"
            ? [
                {
                  at: 1798642800,
                  stage: "pulling",
                  message: "Downloading the Docker image.",
                },
              ]
            : [
                {
                  at: 1798642900,
                  stage: "healthy",
                  message: "Docker reports the new container is healthy.",
                },
              ],
      });
    }
    if (path === "/api/application/update") {
      expect(route.request().postDataJSON()).toEqual({ target: "Build 118" });
      installs++;
      release.install_status = "pending";
    }
    return route.fulfill({
      json: path.startsWith("/api/application/") ? release : [],
    });
  });
  await page.goto("/settings#display");
  const chip = page.locator(".release-chip");
  await expect(chip).toHaveAttribute("data-available", "false");
  await expect(chip.locator(".release-number")).toBeHidden();
  await expect(chip.locator("span").first()).toHaveText("v1.1.4");
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await expect(chip.locator(".release-number")).toBeVisible();
  await expect(chip).toHaveText("v1.1.4117");
  if (process.env.STUDIO_DIR)
    await page
      .locator(".brand-row")
      .screenshot({ path: process.env.STUDIO_DIR + "/version.png" });
  await chip.click();
  await expect(
    page.getByRole("heading", { name: "v1.1.4 · Build 117" }),
  ).toBeVisible();
  await page.getByText("Connect TrueNAS for in-app updates").click();
  await expect(page.getByText("Download the updater")).toHaveAttribute(
    "href",
    "/assets/bookadarr-update.sh",
  );
  release.updater_ready = true;
  await page.getByRole("button", { name: "Check connection" }).click();
  await expect(page.getByText(/Ready for in-app updates/)).toBeVisible();
  if (process.env.STUDIO_DIR)
    await page.screenshot({ path: process.env.STUDIO_DIR + "/25-updates.png" });
  await page.getByRole("button", { name: "Check now" }).click();
  const feedback = page.locator(".update-result");
  await expect(feedback).toContainText("Checking for updates");
  await expect(page.getByRole("button", { name: "Checking…" })).toBeDisabled();
  await expect(feedback).toContainText("You’re up to date");
  await expect(feedback).toContainText("Check complete.");
  if (process.env.CHECK_SHOTS)
    await page.screenshot({ path: process.env.CHECK_SHOTS + "/current.png" });
  await page.getByRole("button", { name: "Check now" }).click();
  await expect(feedback).toContainText("once every 30 seconds");
  await page.getByRole("button", { name: "Check now" }).click();
  await expect(feedback).toContainText("Couldn’t check for updates");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(feedback).toContainText("Checking for updates");
  await expect(feedback).toContainText("Couldn’t check for updates");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(feedback).toContainText("Build 118 is available");
  await expect(page.getByRole("button", { name: "Check now" })).toHaveCount(0);
  await expect(
    page.locator(".software-updates .update-actions button"),
  ).toHaveText(["Install Build 118", "Release notes"]);
  expect(checks).toBe(5);
  expect(installs).toBe(0);
  await expect(chip).toHaveAttribute("data-available", "true");
  if (process.env.STUDIO_DIR)
    await page
      .locator(".brand-row")
      .screenshot({ path: process.env.STUDIO_DIR + "/available.png" });
  await page.getByRole("button", { name: "Install Build 118" }).click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Install Build 118" }),
  ).toBeEnabled();
  expect(installs).toBe(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Install Build 118" }).click();
  await page.getByRole("button", { name: "Install and restart" }).click();
  await expect(page.getByText(/Update requested/)).toBeVisible();
  await expect(page.getByRole("log")).toContainText(
    "Downloading the Docker image.",
  );
  expect(installs).toBe(1);
  release.installed_version = "1.1.4-dev.118+123456789abc";
  release.install_status = "idle";
  release.update_available = false;
  await expect(page.getByText(/Update complete/)).toBeVisible({
    timeout: 20000,
  });
  await expect(page.getByRole("log")).toContainText("new container is healthy");
  await expect(
    page.getByRole("heading", { name: "v1.1.4 · Build 118" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Check now" })).toBeEnabled();
  expect(installs).toBe(1);
});

for (const state of ["update", "current", "offline", "unconfigured"]) {
  test(`sidebar release tracker: ${state}`, async ({ page }) => {
    await page.route("**/api/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      let data: unknown = [];
      if (path === "/api/auth/me")
        data = {
          user: {
            id: "reader",
            role: "member",
            display_name: "Reader",
            permissions: [],
            access_label: "Member",
            onboarding_status: "complete",
          },
          csrf_token: "test",
        };
      if (path === "/api/setup/onboarding") data = { status: "completed" };
      if (path === "/api/application/release")
        data = {
          installed_version: "v1.9.0",
          installed_url:
            state === "unconfigured"
              ? null
              : "https://github.com/example/books/releases/tag/v1.9.0",
          latest_version: state === "update" ? "v1.10.0" : "v1.9.0",
          release_url: "https://github.com/example/books/releases/tag/v1.10.0",
          update_available: state === "update",
          status:
            state === "offline"
              ? "unavailable"
              : state === "unconfigured"
                ? "unconfigured"
                : "checked",
        };
      if (path === "/api/application/releases")
        data = {
          installed_version: "v1.9.0",
          status:
            state === "offline"
              ? "unavailable"
              : state === "unconfigured"
                ? "unconfigured"
                : "checked",
          releases:
            state === "offline" || state === "unconfigured"
              ? []
              : [
                  {
                    version: state === "update" ? "v1.10.0" : "v1.9.0",
                    name:
                      state === "update"
                        ? "Bookadarr v1.10.0"
                        : "Bookadarr v1.9.0",
                    notes:
                      state === "update"
                        ? "## Features\n\n- Reading lists\n"
                        : "Current release notes.",
                    url: `https://github.com/example/books/releases/tag/${state === "update" ? "v1.10.0" : "v1.9.0"}`,
                    published_at: "2026-09-21T13:58:30Z",
                    prerelease: false,
                  },
                  {
                    version: "v1.8.0",
                    name: "Bookadarr v1.8.0",
                    notes: "Earlier fixes.",
                    url: "https://github.com/example/books/releases/tag/v1.8.0",
                    published_at: "2026-08-01T00:00:00Z",
                    prerelease: false,
                  },
                ],
        };
      if (
        new URL(route.request().url()).pathname.includes(
          "/acquisition/preferences/",
        )
      )
        data = { effective: { desired_media: "both" } };
      return route.fulfill({ json: data });
    });
    await page.goto("/settings");
    await page.getByRole("button", { name: "Expand sidebar" }).click();
    const chip = page.locator(".release-chip");
    await expect(chip).toHaveText(state === "update" ? "v1.9.0↑" : "v1.9.0");
    await expect(chip).toHaveAttribute(
      "data-available",
      String(state === "update"),
    );
    const logo = await page.locator(".sidebar .brand").boundingBox();
    const bounds = await chip.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(logo!.x + logo!.width);
    expect(bounds!.y).toBeLessThan(logo!.y + logo!.height);
    await chip.click();
    await expect(page).toHaveURL(/settings#updates$/);
    await page
      .getByRole("button", { name: "Release notes", exact: true })
      .click();
    if (state === "update") {
      const notes = page.getByRole("dialog", { name: "Release notes" });
      await expect(notes.getByText("v1.10.0 is available.")).toBeVisible();
      await expect(
        notes.getByRole("heading", { name: "Bookadarr v1.10.0" }),
      ).toBeVisible();
      await expect(
        notes.getByRole("heading", { name: "Features" }),
      ).toBeVisible();
      await expect(notes.getByText("Reading lists")).toBeVisible();
      await expect(
        notes.getByRole("heading", { name: "Earlier releases" }),
      ).toBeVisible();
      await expect(notes.getByText("Earlier fixes.")).toBeVisible();
      await expect(
        notes.getByRole("link", { name: "View on GitHub" }).first(),
      ).toHaveAttribute(
        "href",
        "https://github.com/example/books/releases/tag/v1.10.0",
      );
      await notes.getByRole("button", { name: "Close release notes" }).click();
      await expect(notes).toHaveCount(0);
    } else if (state === "current") {
      const notes = page.getByRole("dialog", { name: "Release notes" });
      await expect(
        notes.getByText("This installation is up to date."),
      ).toBeVisible();
      await expect(
        notes.getByRole("heading", { name: "Bookadarr v1.9.0" }),
      ).toBeVisible();
      await expect(notes.getByText("Current release notes.")).toBeVisible();
      await notes.getByRole("button", { name: "Close release notes" }).click();
    } else {
      const notes = page.getByRole("dialog", { name: "Release notes" });
      await expect(
        notes.getByText(
          state === "offline"
            ? "Release notes could not be loaded from GitHub."
            : "Release tracking is not configured, so notes from GitHub are unavailable.",
        ),
      ).toBeVisible();
      await notes.getByRole("button", { name: "Close release notes" }).click();
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/settings#updates");
    await expect(page.getByRole("heading", { name: "v1.9.0" })).toBeVisible();
    if (state === "update") {
      await page
        .getByRole("button", { name: "Release notes", exact: true })
        .click();
      const notes = page.getByRole("dialog", { name: "Release notes" });
      await expect(
        notes.getByRole("heading", { name: "Features" }),
      ).toBeVisible();
      const box = await notes.boundingBox();
      expect(box!.width).toBeLessThanOrEqual(390);
      await notes.getByRole("button", { name: "Close release notes" }).click();
    }
  });
}

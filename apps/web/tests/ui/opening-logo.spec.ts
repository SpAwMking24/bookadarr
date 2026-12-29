import { expect, test } from "../fixtures";

test.use({ serviceWorkers: "block", reducedMotion: "no-preference" });

test("opening logo shows each format before Bookadarr and can be skipped", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route("**/api/**", (route) => {
    const data: Record<string, unknown> = {
      "/api/auth/me": {
        user: {
          id: "reader",
          role: "viewer",
          display_name: "Reader",
          onboarding_status: "completed",
          permissions: [],
        },
        csrf_token: "test",
      },
      "/api/setup/onboarding": { status: "completed" },
      "/api/requests": { items: [], total: 0 },
      "/api/magazines/categories": {},
      "/api/magazines/classification": {},
    };
    return route.fulfill({
      json: data[new URL(route.request().url()).pathname] ?? [],
    });
  });
  await page.goto("/magazines");
  const kinds = page.locator(".opening-kinds > span");
  await expect(kinds).toHaveText(["Ebook", "Audiobook", "Podcast", "Magazine"]);
  await expect(kinds.last().locator("svg")).toHaveCount(1);
  const name = page.locator(".opening-name");
  await expect(name).toHaveText("Bookadarr");
  const seek = (time: number) =>
    page.locator(".opening-logo").evaluate((logo, ms) => {
      for (const animation of logo.getAnimations({ subtree: true })) {
        animation.pause();
        animation.currentTime = ms;
      }
    }, time);
  for (let i = 0; i < 4; i++) {
    await seek(1850 + i * 1000);
    await expect(name).toHaveCSS("opacity", "0");
    await expect(kinds.nth(i)).toHaveCSS("opacity", "1");
  }
  await page.screenshot({ path: info.outputPath("magazine.png") });
  await seek(6100);
  await expect(name).toHaveCSS("opacity", "1");
  for (const kind of await kinds.all())
    await expect(kind).toHaveCSS("opacity", "0");
  await page.screenshot({ path: info.outputPath("bookadarr.png") });
  await page.locator(".opening-logo").click();
  await expect(page.locator(".opening-logo")).toHaveCount(0);
  await page.reload();
  await expect(page.locator("#root")).not.toBeEmpty();
  await expect(page.locator(".opening-logo")).toHaveCount(0);
});

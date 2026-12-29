import { expect, test } from "../fixtures";

test.use({ serviceWorkers: "block", reducedMotion: "no-preference" });

test("opening logo cycles through magazines and can be skipped", async ({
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
  await expect(kinds).toHaveText(["Ebook", "Audio", "Podcast", "Magazines"]);
  await expect(kinds.last().locator("svg")).toHaveCount(1);
  await page.locator(".opening-logo").evaluate((logo) => {
    for (const animation of logo.getAnimations({ subtree: true })) {
      animation.pause();
      animation.currentTime = 6350;
    }
  });
  await expect(kinds.last()).toHaveCSS("opacity", "1");
  await expect(kinds.nth(2)).toHaveCSS("opacity", "0");
  await page.screenshot({ path: info.outputPath("magazines.png") });
  await page.locator(".opening-logo").click();
  await expect(page.locator(".opening-logo")).toHaveCount(0);
  await page.reload();
  await expect(page.locator("#root")).not.toBeEmpty();
  await expect(page.locator(".opening-logo")).toHaveCount(0);
});

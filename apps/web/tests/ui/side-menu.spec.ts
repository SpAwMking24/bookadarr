import { test, expect } from "../fixtures";
test.use({ serviceWorkers: "block", reducedMotion: "reduce" });
test("Side menu saves placement, labels and mobile shortcut order", async ({
  page,
}, info) => {
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({
      json:
        path === "/api/auth/me"
          ? {
              user: {
                id: "reader",
                role: "viewer",
                username: "reader",
                display_name: "Reader",
                onboarding_status: "complete",
              },
              csrf_token: "test",
            }
          : path === "/api/setup/onboarding"
            ? { status: "completed" }
            : { items: [], total: 0 },
    });
  });
  await page.setViewportSize({ width: 1300, height: 850 });
  await page.goto("/settings?panel=sidebar#appearance");
  const options = page.locator(".side-options");
  const click = async (name: string) =>
    options.getByRole("button", { name, exact: true }).click();
  const nav = page.locator("#main-navigation");
  const side = page.locator(".app-shell .sidebar");
  await click("Floating");
  await click("Right");
  await click("Bottom");
  await click("Above label");
  await click("Move Library up");
  await page.reload();
  await expect(nav.locator("a").first()).toHaveText("Library");
  await expect(nav.locator("a").first()).toHaveCSS("flex-direction", "column");
  await expect(side).toHaveCSS("border-radius", "22px");
  const theme = await side.locator(".nav-theme").boundingBox();
  const settings = await nav.locator(".nav-settings").boundingBox();
  expect(theme!.y + theme!.height).toBeLessThan(settings!.y);
  expect((await side.boundingBox())!.x).toBeGreaterThan(1150);
  await options.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("desktop.png") });
  await click("After label");
  await click("Minimal");
  await click("Top");
  await expect(nav.locator("a").first()).toHaveCSS(
    "flex-direction",
    "row-reverse",
  );
  await page.setViewportSize({ width: 390, height: 820 });
  await expect(nav).toHaveCSS("flex-direction", "row");
  await expect(nav.locator("a").first()).toHaveText("Library");
  await options.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("phone.png") });
  await click("Reset side menu");
  await page.setViewportSize({ width: 1300, height: 850 });
  await expect(nav.locator("a").first()).toHaveText("Discover");
  await expect(side).toHaveCSS("width", "68px");
  expect((await side.boundingBox())!.x).toBe(0);
});

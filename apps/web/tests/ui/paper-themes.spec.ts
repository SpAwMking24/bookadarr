import { expect, test } from "../fixtures";

test.use({ serviceWorkers: "block" });

test("Paper themes survive reload and fit mobile settings", async ({
  page,
}, info) => {
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const data =
      path === "/api/auth/me"
        ? {
            user: {
              id: "reader",
              role: "admin",
              display_name: "Reader",
              onboarding_status: "complete",
            },
            csrf_token: "test",
          }
        : path === "/api/setup/onboarding"
          ? { status: "completed" }
          : [];
    return route.fulfill({ json: data });
  });
  await page.goto("/settings#appearance");
  const picker = page.locator(".display-settings .paper-picker");
  await expect(picker.getByRole("button")).toHaveCount(7);
  for (const label of ["Kindle", "Midnight", "E-Ink", "Sepia", "Sage"]) {
    const choice = picker.getByRole("button", { name: label, exact: true });
    await choice.click();
    await expect(choice).toHaveAttribute("aria-pressed", "true");
  }
  await page.reload();
  await expect(picker.getByRole("button", { name: "Sage" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator("body")).toHaveCSS(
    "background-color",
    "rgb(223, 233, 223)",
  );
  await picker.screenshot({ path: info.outputPath("sage.png") });
  await page.setViewportSize({ width: 375, height: 700 });
  await picker.getByRole("button", { name: "Midnight" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect(
    await picker.evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBeTruthy();
  await picker.screenshot({ path: info.outputPath("midnight.png") });
});

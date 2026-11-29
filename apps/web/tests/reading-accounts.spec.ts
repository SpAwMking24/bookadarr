import { expect, test } from "./fixtures";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("tracked lists remain manageable when account discovery fails", async ({
  page,
}) => {
  let attempts = 0;
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown = [];
    if (path === "/api/auth/me")
      data = {
        user: {
          id: "reader",
          role: "member",
          display_name: "Reader",
          onboarding_status: "complete",
          permissions: [],
        },
        csrf_token: "test",
      };
    else if (path === "/api/setup/onboarding") data = { status: "completed" };
    else if (path === "/api/lists/page")
      data = { items: [], total: 0, offset: 0, limit: 25 };
    else if (path === "/api/reading-accounts/goodreads") data = null;
    else if (path === "/api/reading-accounts/storygraph") data = null;
    else if (path === "/api/metadata/account") data = { enabled: true };
    else if (path === "/api/reading-accounts/subscriptions")
      data = [
        {
          list_id: "hardcover-list",
          name: "Weekend reading",
          external_id: "123",
          account_id: null,
          subscription: {
            provider: "hardcover",
            enabled: true,
            interval_minutes: 60,
            generation: 1,
            state: "failed",
            message: "Connection needs attention",
            observed_count: 12,
          },
        },
      ];
    else if (path === "/api/metadata/hardcover-lists") {
      attempts++;
      if (attempts === 1)
        return route.fulfill({
          status: 503,
          json: { detail: "Lists temporarily unavailable" },
        });
      data = {
        items: [{ external_id: "123", name: "Weekend reading", count: 12 }],
        next_cursor: null,
      };
    }
    if (
      new URL(route.request().url()).pathname.includes(
        "/acquisition/preferences/",
      )
    )
      data = { effective: { desired_media: "both" } };
    return route.fulfill({ json: data });
  });
  await page.goto("/settings#reading");
  const hardcover = page.getByRole("region", { name: "Hardcover connection" });
  await hardcover.locator(".reading-connection > summary").click();
  await expect(
    hardcover.getByText("Needs attention", { exact: true }),
  ).toBeVisible();
  await expect(
    hardcover.getByRole("button", { name: "Pause tracking Weekend reading" }),
  ).toBeEnabled();
  await hardcover
    .getByRole("button", { name: "Refresh lists", exact: true })
    .click();
  await expect.poll(() => attempts).toBe(2);
  await expect(
    hardcover.getByRole("link", { name: "Weekend reading", exact: true }),
  ).toHaveCount(1);
  await expect(hardcover.getByText("12 books", { exact: true })).toHaveCount(1);
});

import { expect, test } from "../fixtures";

test("Hardcover guided setup, status shelves and Open Library lookup", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let account = {
    configured: false,
    enabled: false,
    status: "not-configured",
    last_error: null,
    last_success_at: null as string | null,
  };
  const follows: unknown[] = [];
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let data: unknown = { items: [], total: 0 };
    if (path === "/api/auth/me")
      data = {
        authenticated: true,
        user: {
          id: "reader",
          username: "reader",
          display_name: "Reader",
          role: "admin",
          access_label: "Admin",
          onboarding_status: "completed",
          permissions: [],
        },
        permissions: {},
      };
    else if (path === "/api/metadata/account" && request.method() === "PUT") {
      account = {
        ...account,
        configured: true,
        enabled: true,
        status: "untested",
      };
      data = account;
    } else if (path === "/api/metadata/account/test") {
      account = { ...account, status: "connected" };
      data = account;
    } else if (path === "/api/metadata/account") data = account;
    else if (path === "/api/reading-accounts/subscriptions") data = [];
    else if (path === "/api/reading-accounts/hardcover-shelves")
      data = [
        { external_id: "1", name: "Want to Read", count: 42 },
        { external_id: "2", name: "Currently Reading", count: 3 },
        { external_id: "3", name: "Read", count: 118 },
      ];
    else if (path === "/api/reading-accounts/openlibrary/check")
      data = {
        username: "mekBot",
        shelves: [
          {
            external_id: "mekBot/want-to-read",
            name: "Want to read",
            count: 7,
          },
          {
            external_id: "mekBot/already-read",
            name: "Already read",
            count: 21,
          },
        ],
      };
    else if (path === "/api/reading-accounts/follow") {
      follows.push(request.postDataJSON());
      data = { list_id: "11111111-1111-4111-8111-111111111111", reused: false };
    } else if (path === "/api/metadata/hardcover-lists")
      data = { items: [], next_cursor: null };
    await route.fulfill({ json: data });
  });
  await page.goto("/settings#reading");
  const hardcover = page.getByRole("region", { name: "Hardcover connection" });
  await hardcover.locator(".reading-connection > summary").click();
  await expect(hardcover.getByText("Goodreads no longer shares")).toBeHidden();
  await hardcover
    .getByText("Bringing books from Goodreads or StoryGraph?")
    .click();
  await expect(
    hardcover.getByRole("link", { name: "Goodreads export ↗" }),
  ).toBeVisible();
  await hardcover.getByLabel("Paste it here").fill("abc123token");
  await hardcover.getByRole("button", { name: "Connect Hardcover" }).click();
  await expect(
    hardcover.getByRole("checkbox", { name: "Want to Read 42 books" }),
  ).toBeVisible();
  await hardcover
    .getByRole("checkbox", { name: "Want to Read 42 books" })
    .check();
  await hardcover.getByRole("checkbox", { name: "Read 118 books" }).check();
  await hardcover.getByRole("button", { name: "Track selected lists" }).click();
  await expect.poll(() => follows.length).toBe(2);
  expect(follows[0]).toMatchObject({
    provider: "hardcover_shelf",
    external_id: "1",
  });
  await hardcover.screenshot({ path: testInfo.outputPath("hardcover.png") });

  const openLibrary = page.getByRole("region", {
    name: "Open Library connection",
  });
  await openLibrary.locator(".reading-connection > summary").click();
  await openLibrary.getByLabel("Open Library username").fill("mekBot");
  await openLibrary.getByRole("button", { name: "Find my shelves" }).click();
  await openLibrary
    .getByRole("checkbox", { name: "Want to read 7 books" })
    .check();
  await openLibrary
    .getByRole("button", { name: "Track selected lists" })
    .click();
  await expect.poll(() => follows.length).toBe(3);
  expect(follows[2]).toMatchObject({
    provider: "openlibrary",
    external_id: "mekBot/want-to-read",
  });
  await expect(
    page.getByRole("region", { name: "Goodreads connection" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "StoryGraph connection" }),
  ).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("mobile.png"),
    fullPage: true,
  });
  expect(errors).toEqual([]);
});

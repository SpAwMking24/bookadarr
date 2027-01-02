import { expect, test } from "../fixtures";

test.use({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } });

for (const role of ["admin", "member"]) {
  test(`automatic retries stay out of actionable reviews for ${role}`, async ({
    page,
  }) => {
    const cases = [
      ["Request access needs attention", "accounts"],
      ["Replacement search failed; review source access", "sources"],
      ["Waiting for replacement approval", "downloaders"],
      ["Download client unavailable", "downloaders"],
      ["The destination folder is unavailable", "libraries"],
      ["An unexpected error stopped the check", ""],
      ["List acquisition is paused or its policy changed", ""],
      [
        "Download paths or category changed; restore the submitted route before connection repair",
        "",
      ],
      [
        "No releases were found on this search page. Try another search or source.",
        "",
      ],
    ];
    const actionable = cases.filter(([, section]) => section).length;
    const items = cases.map(([message], index) => ({
      id: "request-" + index,
      work_id: "book-" + index,
      work_title: "Review sample " + index,
      can_open_book: true,
      approval_status: "approved",
      specification: { mode: "both" },
      reasons: [{ active: true, kind: "manual", label: "Your request" }],
      targets: [
        {
          slot: "audio",
          state: /^(No releases|Download paths)/.test(message)
            ? "wanted"
            : "paused",
          ...(message.startsWith("Download paths")
            ? {
                can_repair: true,
                can_recheck: true,
                needs_review: true,
                attempt_state: "held",
                attempt_id: "old-connection",
              }
            : {}),
          selection_status: "held",
          message,
          next_action: message.startsWith("No releases") ? "search" : "none",
          ...(message.startsWith("List acquisition")
            ? {
                needs_review: true,
                import_state: "held",
                attempt_state: "held",
                review_message: message,
              }
            : {}),
        },
        {
          slot: "ebook",
          state: "wanted",
          attempt_state: "held",
          import_state: "held",
          needs_review: true,
          retry_reason: "no_match",
          retry_at: "2032-01-01T00:00:00Z",
          selection_status: "waiting",
          message:
            "Bookadarr rechecked the saved files but couldn’t verify a single matching edition.",
        },
      ],
    }));
    const writes: string[] = [];
    await page.route("**/api/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (route.request().method() !== "GET") writes.push(path);
      let json: unknown = [];
      if (path === "/api/auth/me")
        json = {
          user: {
            id: "reader",
            role,
            display_name: "Reader",
            onboarding_status: "complete",
            permissions: ["request"],
          },
          csrf_token: "test",
        };
      if (path === "/api/setup/onboarding") json = { status: "completed" };
      if (path === "/api/requests/counts")
        json = {
          active: cases.length,
          review: actionable,
          waiting: cases.length,
        };
      if (path === "/api/requests")
        json = { items, total: items.length, offset: 0 };
      if (path.includes("/cover")) return route.fulfill({ status: 404 });
      return route.fulfill({ json });
    });
    await page.goto("/requests");
    const queued = page.locator(
      '.request-ledger-row[data-state="Queued"]:visible',
    );
    await expect(queued).toHaveCount(items.length + 2);
    await expect(page.getByText("Review updated connections")).toHaveCount(0);
    await expect(
      page.locator('.request-ledger-row[data-state="Paused"]:visible'),
    ).toHaveCount(2);
    await expect(
      queued.locator(".attention-trigger, .control-action"),
    ).toHaveCount(0);
    if (role === "member") {
      await expect(page.getByText("Waiting for an administrator")).toHaveCount(
        actionable,
      );
      await expect(page.locator(".attention-trigger")).toHaveCount(0);
    } else {
      await page
        .getByRole("button", {
          name: "Needs attention " + actionable,
          exact: true,
        })
        .click();
      await expect(queued).toHaveCount(0);
      const dialog = page.getByRole("dialog", { name: "Needs attention" });
      for (const [index, [message, section]] of cases.entries()) {
        if (!section) {
          await expect(
            page
              .locator(".request-ledger-row:visible")
              .filter({ hasText: "Review sample " + index }),
          ).toHaveCount(0);
          continue;
        }
        await page
          .getByRole("button", {
            name: "Needs attention: Review sample " + index + " · Audiobook",
          })
          .click();
        await expect(dialog).toContainText(message);
        await dialog.getByRole("button", { name: "Continue" }).click();
        await expect(dialog.getByRole("link")).toHaveAttribute(
          "href",
          "/settings#" + section,
        );
        await page.keyboard.press("Escape");
      }
    }
    expect(writes).toEqual([]);
  });
}

for (const importing of [false, true]) {
  test(
    importing
      ? "Importing and Downloading show their own format of one request"
      : "Downloading keeps both active formats of one request",
    async ({ page }, testInfo) => {
      const request = {
        id: "dual",
        work_id: "dual",
        work_title: "The War of the Worlds",
        authors: ["H. G. Wells"],
        created_at: "2026-12-28T12:00:00Z",
        can_open_book: true,
        can_withdraw: true,
        approval_status: "approved",
        specification: { mode: "both" },
        reasons: [
          {
            id: "manual",
            kind: "manual",
            label: "Your request",
            active: true,
            approval_status: "approved",
          },
        ],
        targets: ["ebook", "audio"].map((slot, i) => ({
          slot,
          state: "wanted",
          next_action: "downloads",
          attempt_state: importing && !i ? "complete" : "downloading",
          import_state: importing && !i ? "importing" : null,
          processing_stage: importing && !i ? "Converting" : null,
          processing_percent: importing && !i ? 35 : null,
          attempt_id: slot,
          progress: i ? 0.42 : 0.76,
          eta_seconds: i ? 220 : 45,
        })),
      };
      await page.route("**/api/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        let json: unknown = [];
        if (path === "/api/auth/me")
          json = {
            user: {
              id: "reader",
              role: "admin",
              display_name: "Reader",
              onboarding_status: "complete",
              permissions: [],
            },
            csrf_token: "test",
          };
        if (path === "/api/setup/onboarding") json = { status: "completed" };
        if (path === "/api/requests/counts")
          json = { active: 1, downloading: 1, importing: importing ? 1 : 0 };
        if (path === "/api/requests")
          json = { items: [request], total: 1, offset: 0 };
        if (path.includes("/cover")) return route.fulfill({ status: 404 });
        return route.fulfill({ json });
      });
      await page.goto("/requests");
      const filter = page.getByRole("button", {
        name: "Downloading 1",
        exact: true,
      });
      await filter.click();
      await expect(filter).toHaveAttribute("aria-pressed", "true");
      const rows = page.locator(".request-ledger-row:visible");
      if (importing) {
        await expect(rows).toHaveCount(1);
        await expect(rows).toContainText("Audiobook");
        await page
          .getByRole("button", { name: "Importing 1", exact: true })
          .click();
        await expect(rows).toHaveCount(1);
        await expect(rows).toContainText("Ebook");
        await expect(rows).toContainText("Converting 35%");
        await expect(rows.getByRole("progressbar")).toHaveAttribute(
          "value",
          "0.35",
        );
        await page.getByRole("button", { name: "All 1", exact: true }).click();
        await expect(rows).toHaveCount(2);
        return;
      }
      await expect(rows).toHaveCount(2);
      for (const [format, value] of [
        ["Ebook", "0.76"],
        ["Audiobook", "0.42"],
      ]) {
        await expect(
          rows.filter({ hasText: format }).getByRole("progressbar"),
        ).toHaveAttribute("value", value);
      }
      await page.mouse.move(0, 0);
      await page.locator(".requests-board").screenshot({
        path: testInfo.outputPath("Downloading-both-formats.png"),
        animations: "disabled",
      });
    },
  );
}

test("filters show matching previews before slow detail responses", async ({
  page,
}) => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let resumeCounts!: () => void;
  const slowCounts = new Promise<void>((resolve) => {
    resumeCounts = resolve;
  });
  const preview = ["waiting", "review"].map((group) => ({
    id: group,
    group,
    title: group === "waiting" ? "First sample" : "Second sample",
    created_at: "2026-12-28T12:00:00Z",
    mode: group === "review" ? "both" : "audio",
  }));
  const downloads: string[] = [];
  const reads: string[] = [];
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    let json: unknown = [];
    if (url.pathname.endsWith("/source-searches/latest")) {
      expect(url.searchParams.get("request_id")).toBe("review");
      json = {
        id: "matches",
        request_id: "review",
        medium: "audio",
        query: "Second sample",
        status: "completed",
        sources: [],
        profile: {},
        expires_at: "2099-01-01T00:00:00Z",
        items: ["ebook", "audio"].map((medium) => ({
          id: medium,
          current_connection: true,
          expires_at: "2099-01-01T00:00:00Z",
          release: { medium, title: "Second sample " + medium },
          assessment: { blocked: [] },
        })),
      };
    }
    if (url.pathname.endsWith("/download")) {
      downloads.push(url.pathname);
      json = { id: "operation", status: "completed" };
    }
    if (url.pathname === "/api/auth/me")
      json = {
        user: {
          id: "reader",
          role: "admin",
          display_name: "Reader",
          onboarding_status: "complete",
          permissions: [],
        },
        csrf_token: "test",
      };
    if (url.pathname === "/api/setup/onboarding")
      json = { status: "completed" };
    if (url.pathname === "/api/requests/counts") {
      if (url.searchParams.get("preview") === "true") await slowCounts;
      json = {
        active: 2,
        waiting: 1,
        review: 1,
        preview: url.searchParams.get("preview") === "true" ? preview : [],
      };
    }
    if (url.pathname === "/api/requests") {
      reads.push(url.search);
      await pending;
      const items = preview.map((p) => ({
        id: p.id,
        work_id: p.id,
        work_title: p.title,
        created_at: p.created_at,
        can_open_book: true,
        approval_status: "approved",
        specification: { mode: p.mode },
        reasons: [
          {
            active: true,
            label: "Your request",
            kind: "manual",
            approval_status: "approved",
          },
        ],
        targets: [
          ...(p.group === "review"
            ? [
                {
                  slot: "ebook",
                  state: "wanted",
                  selection_status: "waiting",
                  next_action: "none",
                },
              ]
            : []),
          {
            slot: "audio",
            state: "wanted",
            selection_status: "held",
            message:
              p.group === "waiting"
                ? "No release qualified for automatic download. Audio filenames do not establish one numbered track sequence"
                : "Choose a release yourself.",
            next_action: "search",
            retry_at: p.group === "waiting" ? "2030-01-01T00:00:00Z" : null,
            retry_reason: p.group === "waiting" ? "no_match" : null,
          },
        ],
      }));
      json = { items, total: items.length, offset: 0 };
    }
    await route.fulfill({ json });
  });
  await page.goto("/settings#display");
  const badge = page.locator(".sidebar .nav-count");
  await expect(badge).toHaveText("2 active requests");
  await page.locator('.sidebar a[href="/requests"]').click();
  const tabs = page.getByRole("group", { name: "Filter download queue" });
  const updated = page.waitForResponse("**/api/requests/counts?preview=true");
  try {
    await expect(tabs.getByRole("button", { name: "All 2" })).toBeVisible();
    await expect(badge).toHaveText("2 active requests");
  } finally {
    resumeCounts();
  }
  await updated;
  const matches = page.getByLabel("Matching downloads");
  try {
    await expect(tabs.getByRole("button", { name: /Waiting/ })).toHaveCount(0);
    await tabs.getByRole("button", { name: "Queued 1" }).click();
    await expect(matches).toContainText("Queued");
    await expect(matches).toHaveText(/First sample/, { timeout: 1000 });
    await expect(matches).not.toContainText("Second sample");
    await tabs.getByRole("button", { name: "Needs attention 1" }).click();
    await expect(matches).toContainText("Needs attention");
    await expect(matches).toContainText("Second sample", { timeout: 1000 });
    await expect(matches).not.toContainText("Ebook & Audiobook");
    await expect(matches).not.toContainText("First sample");
    expect(reads).toHaveLength(1);
    expect(reads[0]).not.toContain("queue=");
  } finally {
    release();
  }
  await expect(matches).toHaveCount(0);
  const row = page.locator(".request-ledger-row:visible");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Audiobook");
  await expect(row.locator(".request-book-cell")).not.toHaveAttribute(
    "data-continuation",
    "true",
  );
  await expect(row).not.toContainText("Needs attention");
  await expect(row).toContainText("Manual selection");
  const trigger = row.getByRole("button", { name: /Manual selection/ });
  await expect(trigger).toHaveCount(1);
  await expect(trigger).toHaveCSS("box-shadow", "none");
  await expect(trigger).toHaveCSS("font-weight", "500");
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Needs attention" });
  await expect(dialog).toContainText("Choose a release yourself.");
  await expect(dialog).toContainText("Nothing downloads until you confirm.");
  await expect(dialog).not.toContainText("numbered track sequence");
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog.getByLabel("Release medium")).toHaveValue("audio");
  await expect(dialog).not.toContainText("Second sample ebook");
  await dialog.getByRole("button", { name: "Select", exact: true }).click();
  await expect(dialog).toContainText("Step 3 of 3");
  await dialog.getByRole("button", { name: "Back to results" }).click();
  expect(downloads).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await row.getByRole("button", { name: /Manual selection/ }).click();
  await dialog.getByRole("button", { name: "Continue" }).click();
  await dialog.getByRole("button", { name: "Select", exact: true }).click();
  await dialog
    .getByRole("button", { name: /Download Second sample audio/ })
    .click();
  await expect
    .poll(() => downloads)
    .toEqual(["/api/source-searches/matches/results/audio/download"]);
  await expect(page).toHaveURL(/\/requests/);
  await page.keyboard.press("Escape");
  await tabs.getByRole("button", { name: "Queued 2" }).click();
  await expect(row).toHaveCount(2);
  await expect(row.first()).toContainText("First sample");
  await expect(row.last()).toContainText("Ebook");
  await expect(row.first()).toContainText("Next automatic search in");
  await expect(row.first()).not.toContainText("Manual selection");
  await expect(row.last()).toContainText("Queued");
  await expect(row.last()).not.toContainText("Manual selection");
});

test("opening blocked imports and magazines is read-only on mobile", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const writes: string[] = [];
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== "GET" && path.includes("/acquisition/"))
      writes.push(path);
    let json: unknown = [];
    if (path === "/api/auth/me")
      json = {
        user: {
          id: "reader",
          role: "admin",
          display_name: "Reader",
          onboarding_status: "complete",
          permissions: [],
        },
        csrf_token: "test",
      };
    if (path === "/api/setup/onboarding") json = { status: "completed" };
    if (path === "/api/requests/counts") json = { active: 2, review: 2 };
    if (path === "/api/catalog/works/dual")
      json = { id: "dual", title: "Both blocked", authors: ["Sample author"] };
    if (path === "/api/metadata/works/dual")
      json = { versions: [], fields: {}, sources: [] };
    if (path.endsWith("/source-searches/latest"))
      json = {
        id: "results",
        query: "Both blocked",
        request_id: "dual",
        medium: "ebook",
        profile: {},
        items: [],
        sources: [],
        status: "completed",
        expires_at: "2099-01-01T00:00:00Z",
      };
    if (path === "/api/requests")
      json = {
        total: 2,
        offset: 0,
        items: [
          {
            id: "dual",
            work_id: "dual",
            work_title: "Both blocked",
            can_open_book: true,
            approval_status: "approved",
            specification: { mode: "both" },
            reasons: [{ active: true, label: "Your request", kind: "manual" }],
            targets: ["ebook", "audio"].map((slot) => ({
              slot,
              state: "wanted",
              selection_status: "held",
              ...(slot === "ebook"
                ? {
                    attempt_state: "held",
                    import_state: "held",
                    needs_review: true,
                    review_message:
                      "No catalog edition of this format matches. Search for the book and add an edition from the file",
                  }
                : {}),
              next_action: "search",
            })),
          },
          {
            id: "held",
            work_id: "book",
            work_title: "Sample book",
            approval_status: "approved",
            specification: { mode: "both" },
            reasons: [{ active: true, label: "Your request", kind: "manual" }],
            targets: [
              {
                slot: "ebook",
                state: "wanted",
                attempt_state: "complete",
                attempt_id: "test",
                needs_review: true,
                can_claim: true,
                review_revision: "r",
                review_message: "Edition could not be verified.",
              },
              {
                slot: "audio",
                state: "wanted",
                selection_status: "waiting",
                retry_at: "2030-01-01T00:00:00Z",
                next_action: "none",
              },
            ],
          },
        ],
      };
    if (path === "/api/magazines/downloads")
      json = [
        {
          publication: "Sample magazine",
          title: "January",
          state: "failed",
          message: "Source unavailable",
          date: "2026-12-28T12:00:00Z",
        },
      ];
    await route.fulfill({ json });
  });
  await page.goto("/requests");
  const rows = page.locator(".request-ledger-row:visible");
  await expect(rows).toHaveCount(5);
  await page
    .getByRole("button", { name: "Needs attention 3", exact: true })
    .click();
  await expect(rows).toHaveCount(4);
  await expect(rows.filter({ hasText: "Queued" })).toHaveCount(0);
  await expect(rows.filter({ hasText: "Both blocked" })).toHaveCount(2);
  await expect(rows.filter({ hasText: "Sample book" })).toContainText("Ebook");
  const dialog = page.getByRole("dialog", { name: "Needs attention" });
  await page
    .getByRole("button", { name: /Find another download · Ebook/ })
    .click();
  await expect(dialog).not.toContainText("Ask an administrator");
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog).not.toContainText("Edit details");
  await expect(dialog).not.toContainText("close this review");
  await expect(dialog.getByLabel("Release medium")).toHaveValue("ebook");
  await expect(dialog).toContainText("No available matches");
  await expect(page).toHaveURL(/\/requests/);
  await dialog.getByRole("button", { name: "Back to issue" }).click();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await page
    .getByRole("button", { name: /Find another download · Ebook/ })
    .click();
  await expect(dialog).toContainText("Step 1 of 3");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: /Review · Ebook/ }).click();
  await expect(dialog).toContainText("Edition could not be verified.");
  await expect(
    dialog.getByRole("button", { name: "Review", exact: true }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await page
    .getByRole("button", { name: /Needs attention: Sample magazine/ })
    .click();
  await expect(dialog).toContainText("Source unavailable");
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(
    dialog.getByRole("link", { name: "Download sources" }),
  ).toHaveAttribute("href", "/settings#sources");
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  expect(writes).toEqual([]);
});

test("queue counters filter all pages and restore the right cover for each issue", async ({
  page,
}) => {
  const images = process.env.QUEUE_ART_DIR;
  const editions = ["OCT 26", "NOV 26", "DEC 26", "JAN 27", "JAN 27"].map(
    (label, i) => ({
      label,
      cover:
        "https://www.newsstand.co.uk/issueimages/" +
        (i < 3 ? "230x320/" : "220x306/") +
        ["2823125", "2824749", "2827979", "2829601", "2831984"][i] +
        ".jpg",
    }),
  );
  const issues = ["2026-10", "2026-11", "2026-12", "2027-01", ""].map(
    (title, i) => ({
      publication: i === 4 ? "Stuff" : "Airgun World",
      title,
      genre: i === 4 ? "Technology" : "Sport",
      cover: i === 1 ? editions[1].cover : null,
      date: "2026-12-29T12:00:00Z",
      state: i === 0 ? "downloading" : i === 1 ? "failed" : "queued",
      retry_at: i === 1 ? "2030-01-01T00:00:00Z" : null,
      progress: i === 0 ? 0.64 : null,
    }),
  );
  const requests = ["downloading", "searching"].map((group, i) => ({
    id: group,
    work_id: group,
    work_title: i ? "The Time Machine" : "The War of the Worlds",
    authors: ["H. G. Wells"],
    created_at: "2026-12-28T12:00:00Z",
    owner_name: "Reader",
    can_open_book: true,
    can_withdraw: true,
    approval_status: "approved",
    specification: { mode: i ? "ebook" : "both" },
    reasons: [
      {
        id: group,
        kind: "manual",
        active: true,
        label: "Your request",
        approval_status: "approved",
      },
    ],
    targets: [
      ...(!i
        ? [
            {
              slot: "ebook",
              state: "wanted",
              selection_status: "waiting",
              next_action: "none",
            },
          ]
        : []),
      {
        slot: i ? "ebook" : "audio",
        state: "wanted",
        next_action: i ? "search" : "downloads",
        selection_status: i ? "running" : null,
        attempt_state: i ? null : "downloading",
        progress: i ? null : 0.42,
        eta_seconds: i ? null : 220,
      },
    ],
  }));
  const offsets: number[] = [];
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    let json: unknown = { items: [], total: 0 };
    if (path === "/api/auth/me")
      json = {
        user: {
          id: "reader",
          role: "admin",
          display_name: "Reader",
          onboarding_status: "complete",
          permissions: [],
        },
        csrf_token: "test",
      };
    if (path === "/api/setup/onboarding") json = { status: "completed" };
    if (path === "/api/requests/counts")
      json = { active: 2, downloading: 1, searching: 1 };
    if (path === "/api/requests") {
      expect(url.searchParams.has("queue")).toBe(false);
      const offset = Number(url.searchParams.get("offset"));
      offsets.push(offset);
      json = {
        items: requests.slice(offset, offset + 1),
        total: requests.length,
        offset,
      };
    }
    if (path === "/api/magazines/downloads") json = issues;
    if (path === "/api/magazines") json = [];
    if (path === "/api/magazines/discovery/Sport")
      json = [{ name: "Airgun World", id: "1360", ...editions[3] }];
    if (path === "/api/magazines/discovery/Technology")
      json = [{ name: "Stuff", id: "13057", ...editions[4] }];
    if (path === "/api/magazines/discovery/Sport/1360")
      json = editions.slice(0, 4);
    if (path === "/api/catalog/cover-image") {
      const file = url.searchParams.get("url")?.split("/").pop();
      if (images && file && /^\d+\.jpg$/.test(file))
        return route.fulfill({ path: images + "/" + file });
      return route.fallback();
    }
    if (path.includes("/cover")) return route.fulfill({ status: 404 });
    return route.fulfill({ json });
  });
  await page.goto("/requests");
  const table = page.locator(".request-ledger");
  const rows = table.locator(".request-ledger-row:visible");
  await expect(rows).toHaveCount(8);
  await expect(page.locator(".ledger-count-line")).toHaveCount(0);
  await expect(page.locator(".requests-count")).toHaveClass(/sr-only/);
  await expect(page.getByText(/\d+ requests? shown/)).toHaveCount(0);
  for (const [i, edition] of editions.entries()) {
    const img = rows.nth(i).locator(".issue-art img");
    await expect(img).toHaveAttribute(
      "src",
      "/api/catalog/cover-image?size=320&url=" +
        encodeURIComponent(edition.cover),
    );
    await expect(img).toBeVisible();
    await expect
      .poll(() => img.evaluate((x) => (x as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
  }
  const groups = page.getByRole("group", { name: "Filter download queue" });
  await expect(groups.getByRole("button", { name: "All 7" })).toBeVisible();
  await groups.getByRole("button", { name: "All 7" }).click({ trial: true });
  if (images)
    await page
      .locator(".requests-board")
      .screenshot({ path: images + "/Downloads-desktop.png" });
  expect(offsets.slice(0, 2)).toEqual([0, 1]);
  const readsBefore = offsets.length;
  const savedRow = await rows.last().elementHandle();
  await groups.getByRole("button", { name: "Downloading 2" }).click();
  await expect(rows).toHaveCount(2);
  const book = rows.filter({ hasText: "The War of the Worlds" });
  await expect(book).toContainText("Audiobook");
  await expect(book).toContainText("42%");
  await expect(book.locator(".request-book-cell")).not.toHaveAttribute(
    "data-continuation",
    "true",
  );
  await expect(rows.filter({ hasText: /Queued|Ebook/ })).toHaveCount(0);
  await expect(page.locator(".sidebar .nav-count")).toHaveText(
    "7 active requests",
  );
  expect(
    await savedRow!.evaluate(
      (el) => el.isConnected && el.hasAttribute("hidden"),
    ),
  ).toBe(true);
  await groups.getByRole("button", { name: "Searching 1" }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("The Time Machine");
  await expect(
    groups.getByRole("button", { name: /Needs attention/ }),
  ).toHaveCount(0);
  await groups.getByRole("button", { name: "Queued 5" }).click();
  await expect(rows).toHaveCount(5);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(rows).toHaveCount(8);
  expect(offsets).toHaveLength(readsBefore);
  expect(await savedRow!.isVisible()).toBe(true);
  await expect(rows.filter({ hasText: "The War of the Worlds" })).toHaveCount(
    2,
  );
  await page.getByLabel("Filter by status").click();
  const menu = page.getByRole("listbox");
  await expect(menu).toBeVisible();
  expect((await menu.boundingBox())!.width).toBeLessThan(300);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(table).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  if (images) await page.screenshot({ path: images + "/Downloads-mobile.png" });
  await page.getByLabel("Filter by book").fill("world 2026-12");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("2026-12");
});

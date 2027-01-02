import { expect, test } from "../fixtures";
import { buildSampleEpub } from "./sampleEpub";

test.use({ serviceWorkers: "block" });

for (const scenario of [
  "folder-check",
  "existing-copy",
  "occupied",
  "occupied-retry",
  "identified",
  "language",
  "language-audio",
  "language-decline",
  "language-unavailable",
  "untagged",
  "ambiguous",
  "retry",
  "automatic",
  "conflict",
  "unknown-conflict",
  "stale-review",
  "unavailable-review",
  "series-identified",
  "series-unidentified",
] as const) {
  test(`download review ${scenario} keeps the decision visible and reuses the saved request`, async ({
    page,
  }, testInfo) => {
    let imported = false;
    const languageReview = scenario.startsWith("language");
    const audioPreview = languageReview && scenario !== "language";
    let previewReads = 0;
    let progressReads = 0;
    let checking = scenario === "folder-check";
    let automaticRetries = 0;
    let plans = 0;
    let editions = 0;
    let matchRequests = 0;
    let reviewAvailable = false;
    const submissions: { key: string | undefined; body: unknown }[] = [];
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const title =
      "The Anxious Generation: How the Great Rewiring of Childhood is Causing an Epidemic of Mental Illness";
    const series = scenario.startsWith("series-");
    const occupied = scenario.startsWith("occupied");
    const existing = scenario === "existing-copy";
    const writes: string[] = [];
    const files = occupied
      ? Array.from(
          { length: 65 },
          (_, i) => String(i + 1).padStart(3, "0") + ".mp3",
        )
      : scenario === "untagged" || scenario === "language-decline"
        ? ["01.mp3", "02.mp3"]
        : series
          ? ["Modern Childhood, Book 2.m4b"]
          : [
              audioPreview
                ? "The Anxious Generation.m4b"
                : "The Anxious Generation.epub",
            ];
    const medium =
      scenario === "untagged" || series || occupied || existing || audioPreview
        ? "audio"
        : "ebook";
    const group = {
      key: "group",
      medium,
      title: "The Anxious Generation",
      authors: ["Jonathan Haidt"],
      narrators: [],
      files: files.map((path) => ({ path, role: "media" })),
    };
    const candidate = {
      work_id: "book",
      version_id: "version",
      identifier_match: true,
      reasons: [
        "Embedded edition identifier matches",
        "Embedded authors agree",
      ],
      conflicts: series ? [] : ["Embedded title is missing or differs"],
      title,
      authors: group.authors,
    };
    const destination = {
      id: "destination",
      library_id: "library",
      medium,
      enabled: true,
      publication_available: true,
      backend_path: "/media/books",
      revision: "route-revision",
      mode: "hardlink",
    };
    const plan = {
      id: "plan",
      inspection_id: "download",
      revision: "plan-revision",
      document: {
        profile: { layout: "conventional" },
        version_revisions: { version: "version-revision" },
        destinations: { [medium]: "destination" },
        plan: {
          items: [
            {
              group_id: "group",
              work_id: "book",
              title,
              medium,
              state: "ready",
              folder: "audiobooks/Jonathan Haidt/The Anxious Generation",
              files: [],
            },
          ],
        },
      },
    };
    await page.route("**/api/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (audioPreview && route.request().method() === "POST")
        writes.push(path);
      if (path.endsWith("/decline-audio")) {
        expect(route.request().postDataJSON()).toEqual({
          attempt_id: "attempt",
          inspection_revision: "inspection-revision",
          grouping_revision: "grouping-revision",
          reviewed_language: "fr",
        });
        return route.fulfill({ status: 204 });
      }
      if (path === "/api/organization/imports/run") {
        progressReads++;
        const done = progressReads > 1;
        return route.fulfill({
          json: {
            id: "run",
            entries: [
              {
                state: done ? "confirmed" : "publishing",
                message: done ? "Available" : "Importing 46%",
              },
            ],
          },
        });
      }
      if (existing && route.request().method() === "POST") {
        writes.push(path);
        if (path === "/api/library/assets/existing/match") {
          expect(route.request().postDataJSON()).toMatchObject({
            work_id: "book",
            expected_revision: "revision",
            whole_book: true,
          });
          return route.fulfill({ status: 204 });
        }
      }
      let data: unknown = { items: [], total: 0 };
      if (path === "/api/auth/me")
        data = {
          user: {
            id: "reader",
            role: "admin",
            username: "reader",
            display_name: "Reader",
          },
          csrf_token: "test",
        };
      else if (path === "/api/setup/onboarding") data = { status: "completed" };
      else if (path === "/api/listen/assets/existing" && (occupied || existing))
        data = {
          asset_id: "existing",
          tracks: [
            {
              duration: 39678.29,
              chapters: Array.from({ length: 164 }, () => ({})),
            },
          ],
        };
      else if (path === "/api/library/assets" && (occupied || existing)) {
        if (existing)
          expect(
            new URL(route.request().url()).searchParams.get("asset_id"),
          ).toBe("existing");
        const asset = {
          id: "existing",
          match_status: "needs-review",
          match_revision: "revision",
          state: "present",
          work_ids: ["book"],
          title,
          medium,
          library_id: "library",
          read_issues: ["narrators"],
          files: [
            {
              path: "/media/books/Jonathan Haidt/The Anxious Generation/Existing.m4b",
            },
          ],
        };
        data = {
          items: [
            asset,
            {
              ...asset,
              id: "different",
              files: [{ path: "/media/books/Other/Unrelated.m4b" }],
            },
          ],
        };
      } else if (path === "/api/requests")
        data = {
          items:
            (languageReview || existing) && !(audioPreview && imported)
              ? [
                  {
                    id: "review",
                    can_open_book: true,
                    work_id: "book",
                    work_title: title,
                    approval_status: "approved",
                    specification: { mode: medium },
                    reasons: [
                      { active: true, label: "Your request", kind: "manual" },
                    ],
                    targets: [
                      existing
                        ? {
                            slot: medium,
                            state: "awaiting-inventory",
                            needs_review: true,
                            message:
                              "A possible copy is already in your library.",
                            review_asset_id: "existing",
                          }
                        : {
                            slot: medium,
                            state: "wanted",
                            attempt_state: "complete",
                            attempt_id: "attempt",
                            needs_review: true,
                            inspection_id: "download",
                            review_message:
                              "The files use a different language",
                          },
                    ],
                  },
                ]
              : audioPreview && imported
                ? []
                : [{ targets: [{ inspection_id: "next-download" }] }],
          total: audioPreview && imported ? 0 : 1,
        };
      else if (path === "/api/requests/counts") data = { active: 1, review: 1 };
      else if (path === "/api/acquisition/profiles") data = [];
      else if (path.endsWith("/source-searches/latest"))
        data = {
          id: "alt",
          query: title,
          request_id: "review",
          medium: "ebook",
          profile: {},
          items: [],
          sources: [],
          status: "completed",
          expires_at: "2099-01-01T00:00:00Z",
        };
      else if (path === "/api/magazines/downloads") data = [];
      else if (path === "/api/organization/inspections/download")
        data = {
          id: "download",
          state: "ready",
          relative_path: "The Anxious Generation",
          plan_id: imported || occupied || checking ? "plan" : null,
          snapshot: {
            revision: "inspection-revision",
            files: files.map((path) => ({
              path,
              extension: path.split(".").pop(),
              identity: { size: 5242880 },
              technical:
                medium === "audio" ? { duration: 600, codec: "mp3" } : null,
              medium,
              state: "inspected",
            })),
          },
          download: {
            attempt_id: "attempt",
            work_id: "book",
            title,
            authors: group.authors,
            medium,
            destination: "/media/books",
            mode: "hardlink",
            state: checking
              ? "awaiting-library"
              : imported
                ? "complete"
                : "held",
            can_retry: scenario === "automatic" || languageReview,
            catalog_language: "en",
            destination_id: "destination",
            file_conflicts: languageReview
              ? ["The files use a different language"]
              : scenario === "unknown-conflict"
                ? ["The files name a different book"]
                : [],
            message:
              scenario === "untagged"
                ? "Audio files need a complete numbered sequence or matching track totals"
                : "Embedded title is missing or differs",
          },
        };
      else if (path.endsWith("/preview/0")) {
        if (audioPreview) {
          if (route.request().headers().range !== "bytes=0-0") {
            // A short, silent PCM fixture. Only an explicit Play can request it.
            const wav = Buffer.alloc(16044, 128);
            wav.write("RIFF", 0);
            wav.writeUInt32LE(wav.length - 8, 4);
            wav.write("WAVEfmt ", 8);
            wav.writeUInt32LE(16, 16);
            wav.writeUInt16LE(1, 20);
            wav.writeUInt16LE(1, 22);
            wav.writeUInt32LE(8000, 24);
            wav.writeUInt32LE(8000, 28);
            wav.writeUInt16LE(1, 32);
            wav.writeUInt16LE(8, 34);
            wav.write("data", 36);
            wav.writeUInt32LE(16000, 40);
            return route.fulfill({ contentType: "audio/wav", body: wav });
          }
          expect(route.request().headers().range).toBe("bytes=0-0");
          previewReads++;
          if (scenario === "language-unavailable" && previewReads === 1)
            return route.fulfill({
              status: 409,
              json: { detail: "File changed" },
            });
          return route.fulfill({
            status: 206,
            contentType: "audio/mp4",
            headers: { "Content-Range": "bytes 0-0/5242880" },
            body: "a",
          });
        }
        return route.fulfill({
          contentType: "application/epub+zip",
          body: buildSampleEpub(),
        });
      } else if (path === "/api/organization/inspections/download/retry") {
        automaticRetries++;
        imported = true;
        data = {
          id: "download",
          state: "ready",
          plan_id: "plan",
          download: {
            work_id: "book",
            title,
            authors: group.authors,
            medium,
            state: "complete",
          },
        };
      } else if (path.endsWith("/grouping"))
        data = {
          revision: "grouping-revision",
          content: { groups: [group], excluded: [] },
        };
      else if (path.endsWith("/matches")) {
        matchRequests++;
        expect(
          new URL(route.request().url()).searchParams.get("grouping_revision"),
        ).toBe("grouping-revision");
        if (scenario === "stale-review" && matchRequests === 1)
          return route.fulfill({
            status: 409,
            json: { detail: "File groups changed; reload before matching" },
          });
        if (scenario === "unavailable-review" && !reviewAvailable)
          return route.fulfill({
            status: 503,
            json: { detail: "Review temporarily unavailable" },
          });
        data = {
          items: [
            {
              group_key: "group",
              status: "review",
              revision: "match-revision",
              evidence: {
                languages: languageReview ? ["fr"] : [],
                issues: [],
                titles:
                  scenario === "conflict"
                    ? ["A Different Book"]
                    : series
                      ? ["Modern Childhood, Book 2"]
                      : [],
                authors: [],
              },
              candidates:
                languageReview ||
                scenario === "untagged" ||
                scenario === "unknown-conflict" ||
                scenario === "series-unidentified"
                  ? []
                  : scenario === "ambiguous"
                    ? [candidate, { ...candidate, version_id: "other-version" }]
                    : [candidate],
            },
          ],
          total: 1,
        };
      } else if (path === "/api/organization/settings")
        data = { revision: "settings-revision" };
      else if (path === "/api/organization/destinations") data = [destination];
      else if (path === "/api/organization/inspections/download/editions") {
        editions++;
        expect(route.request().postDataJSON().work_id).toBe("book");
        if (scenario === "language") {
          expect(route.request().postDataJSON().reviewed_language).toBe("fr");
          if (editions === 1)
            return route.fulfill({ status: 502, body: "Bad gateway" });
        }
        data = { version_id: "version" };
      } else if (path === "/api/organization/inspections/download/plans") {
        plans++;
        const body = route.request().postDataJSON();
        expect(body.selections).toEqual([
          {
            group_key: "group",
            work_id: "book",
            version_id: "version",
            full_content: true,
            contents_confirmed: false,
            ...(languageReview ? { reviewed_language: "fr" } : {}),
          },
        ]);
        expect(body.destinations).toEqual({ [medium]: "destination" });
        if (scenario === "language" && plans === 1)
          return route.fulfill({ status: 502, body: "Bad gateway" });
        data = plan;
      } else if (path === "/api/organization/plans/plan") data = plan;
      else if (path === "/api/organization/plans/plan/imports") {
        if (route.request().method() === "POST") {
          submissions.push({
            key: route.request().headers()["idempotency-key"],
            body: route.request().postDataJSON(),
          });
          if (scenario === "language" && submissions.length === 1)
            return route.fulfill({ status: 502, body: "Bad gateway" });
          if (scenario === "retry" && submissions.length === 1)
            return route.fulfill({
              status: 503,
              json: { detail: "Library temporarily unavailable" },
            });
          imported = true;
          if (audioPreview)
            return route.fulfill({
              status: 202,
              json: {
                id: "run",
                plan_id: "plan",
                entries: [{ state: "queued", message: "Queued" }],
              },
            });
        }
        data = [
          {
            id: "run",
            plan_id: "plan",
            entries: [
              {
                id: "entry",
                group_id: "group",
                destination_id: "destination",
                state: occupied ? "held" : "confirmed",
                message:
                  scenario === "occupied-retry"
                    ? "Destination belongs to another item"
                    : occupied
                      ? "Destination exists and belongs to another item"
                      : "Available in your library",
                can_retry: occupied,
                can_cancel: occupied,
                ...(checking
                  ? {
                      state: "awaiting-library",
                      message:
                        "Bookadarr saved the files and is checking them in your library folder.",
                      published_at: "2027-01-01T15:52:46Z",
                      can_retry: true,
                      cover_export: {
                        state: "prepared",
                        message:
                          "Selected catalog cover prepared for initial export",
                      },
                    }
                  : {}),
              },
            ],
          },
        ];
      } else if (
        path === "/api/organization/download-roots" ||
        path === "/api/organization/inspections"
      )
        data = [];
      await route.fulfill({ json: data });
    });
    if (existing) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/requests");
      await page.getByRole("button", { name: "Review existing copy" }).click();
      const guide = page.getByRole("dialog", { name: "Needs attention" });
      await guide.getByRole("button", { name: "Review", exact: true }).click();
      await expect(guide).toContainText("Existing.m4b");
      await expect(guide).toContainText("11:01:18 · 164 chapters");
      await expect(guide).not.toContainText("Unrelated.m4b");
      await guide.getByRole("button", { name: "Use existing copy" }).click();
      await expect(guide).toContainText("Step 3 of 3");
      expect(writes).toEqual([]);
      await guide.getByRole("button", { name: "Confirm match" }).click();
      await expect(guide).not.toBeVisible();
      expect(writes).toEqual(["/api/library/assets/existing/match"]);
      expect(errors).toEqual([]);
      return;
    }
    if (languageReview) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/requests");
      await page
        .getByRole("button", { name: "Check language", exact: true })
        .click();
      const guide = page.getByRole("dialog", { name: "Needs attention" });
      await expect(guide).toContainText(
        audioPreview ? "Step 1 of 2" : "Step 1 of 3",
      );
      await expect(guide).toContainText(
        audioPreview
          ? "Listen to the recording"
          : "View the file contents and check the language",
      );
      await expect(guide).not.toContainText("title and author");
      await guide
        .getByRole("button", { name: "View file", exact: true })
        .click();
      const preview = page.getByRole("dialog", { name: "File preview" });
      if (audioPreview) {
        await expect(preview).toHaveCount(0);
        await expect(guide).toContainText(files[0]);
        await expect(guide).toContainText("Step 2 of 2");
        await expect(guide.getByRole("checkbox")).toHaveCount(0);
        await expect(
          guide.getByRole("button", { name: /Back|Find another|View file/ }),
        ).toHaveCount(0);
        if (scenario === "language-unavailable") {
          await expect(guide).toContainText("try again automatically");
          await expect(guide.locator("audio")).toHaveCount(0);
          await expect(
            guide.getByRole("button", { name: /Confirm|Decline|Play/ }),
          ).toHaveCount(0);
        }
        const play = guide.getByRole("button", { name: "Play", exact: true });
        await expect(play).toBeVisible();
        const player = guide.locator("audio[controls]");
        expect(
          await player.evaluate(
            (el: HTMLAudioElement) =>
              el.paused && !el.autoplay && el.preload === "none",
          ),
        ).toBe(true);
        await play.click();
        await expect(player).toBeVisible();
        await expect(page.getByRole("dialog")).toHaveCount(1);
        expect(
          await guide.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
        expect(writes).toEqual([]);
        if (scenario === "language-decline") {
          await guide
            .getByRole("button", { name: "Decline", exact: true })
            .click();
          await expect(guide).toContainText(
            "Queued to search for another audiobook",
          );
          expect(writes).toEqual([
            "/api/organization/inspections/download/decline-audio",
          ]);
        } else {
          await guide
            .getByRole("button", { name: "Confirm", exact: true })
            .click();
          await expect(guide).toContainText("Importing · 46%");
          await expect(guide.locator("audio")).toHaveCount(0);
          await expect(guide).toContainText("Imported · 100%");
          expect(editions).toBe(1);
          expect(plans).toBe(1);
          expect(submissions).toHaveLength(1);
        }
        await expect(guide).toHaveCount(0);
        await expect(page).toHaveURL(/\/requests/);
        expect(errors).toEqual([]);
        return;
      }
      await expect(
        preview.getByRole("button", { name: "Next page" }),
      ).toBeVisible();
      expect(automaticRetries + editions + plans + submissions.length).toBe(0);
      await preview.getByRole("button", { name: "Back to review" }).click();
      await expect(guide).toContainText("Step 2 of 3");
      await expect(guide).toContainText(
        "Downloaded file: The Anxious Generation.epub",
      );
    } else await page.goto("/organization/inspections?inspection=download");
    if (checking) {
      const result = page.getByRole("region", { name: "Import result" });
      await expect(result).toContainText("Checking library files");
      await expect(result).toContainText("library folder");
      await expect(result).not.toContainText("initial export");
      await expect(result.getByRole("button")).toHaveCount(0);
      checking = false;
      imported = true;
      await expect(result).toContainText("Available in your library");
      expect(automaticRetries + submissions.length).toBe(0);
      expect(errors).toEqual([]);
      return;
    }
    if (occupied) {
      await expect(
        page.getByText("Download complete · 65 MP3 tracks"),
      ).toBeVisible();
      const result = page.getByRole("region", { name: "Import result" });
      await expect(result).toContainText("Existing.m4b");
      await expect(result).toContainText("11:01:18 · 164 chapters");
      await expect(page.getByText("65 MP3 tracks · 10:50:00")).toBeVisible();
      await expect(result).not.toContainText("Unrelated.m4b");
      await expect(result).not.toContainText("belongs to another item");
      await result
        .getByRole("button", { name: "Review existing copy" })
        .click();
      await expect(
        result.getByRole("button", { name: "Confirm match" }),
      ).toBeVisible();
      expect(automaticRetries + editions + plans + submissions.length).toBe(0);
      expect(errors).toEqual([]);
      return;
    }
    if (scenario === "automatic") {
      await expect(page.locator(".download-import-state")).toHaveText(
        "In library",
      );
      expect(automaticRetries).toBe(1);
      expect(editions).toBe(0);
      expect(plans).toBe(0);
      expect(errors).toEqual([]);
      return;
    }
    const review = page.getByRole("region", {
      name: "Download next step",
    });
    await expect(review).toBeVisible();
    if (scenario === "unavailable-review") {
      await expect(
        review.getByText("Review temporarily unavailable"),
      ).toBeVisible();
      reviewAvailable = true;
      await review.getByRole("button", { name: "Refresh review" }).click();
    }
    await expect(page.getByLabel("Find catalog book")).not.toBeVisible();
    await expect(
      page.getByText("Inspection details", { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByText("Files and naming", { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByText("Change book or file selection", { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByText("inspection-revision", { exact: false }),
    ).toHaveCount(0);
    if (scenario === "language") {
      await expect(review).toContainText("File: French · Catalogue: English");
      await review
        .getByRole("button", { name: "Find another download" })
        .click();
      await expect(page.getByLabel("Release medium")).toHaveValue("ebook");
      await expect(page).toHaveURL(/\/requests/);
      await page.getByRole("button", { name: "Back to file review" }).click();
      await expect(review).toContainText("File: French · Catalogue: English");
      const accept = review.getByRole("button", { name: "Confirm and import" });
      await expect(accept).toHaveCount(0);
      await page.getByRole("button", { name: "View file" }).click();
      const dialog = page.getByRole("dialog", { name: "File preview" });
      await expect(
        dialog.getByRole("button", { name: "Next page" }),
      ).toBeVisible();
      await dialog.getByRole("button", { name: "Back to review" }).click();
      const guide = page.getByRole("dialog", { name: "Needs attention" });
      const proceed = review.getByRole("button", {
        name: "The language is correct",
      });
      await proceed.click();
      await expect(guide).toContainText("Step 3 of 3");
      await expect(review).toContainText(
        "The language is correct and the book is complete",
      );
      await expect(accept).toBeDisabled();
      await review.getByRole("checkbox").check();
      await review.getByRole("button", { name: "Back to review" }).click();
      await proceed.click();
      await expect(accept).toBeDisabled();
      expect(
        await guide.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      expect(automaticRetries + editions + plans + submissions.length).toBe(0);
      await review.getByRole("checkbox").check();
      await accept.click();
      await expect(
        review.getByRole("button", { name: "Reconnecting…" }),
      ).toBeDisabled();
      await expect(page.locator(".download-import-state")).toHaveText(
        "In library",
        { timeout: 12000 },
      );
      expect(editions).toBe(2);
      expect(plans).toBe(2);
      expect(submissions).toHaveLength(2);
      expect(submissions[0].key).toBeTruthy();
      await expect.poll(() => submissions[1]).toEqual(submissions[0]);
      expect(errors).toEqual([]);
      return;
    }
    if (scenario === "ambiguous") {
      await expect(
        review.getByRole("heading", { name: "Which edition is this?" }),
      ).toBeVisible();
      await expect(review.getByRole("row")).toHaveCount(3);
      await expect(
        review.getByRole("button", { name: "Use selected edition" }),
      ).toBeDisabled();
      await expect(
        review.getByRole("link", { name: "Find another download" }),
      ).toHaveAttribute("href", "/books/book?tab=sources");
      await expect(
        review.getByRole("button", { name: "Add to library" }),
      ).toHaveCount(0);
      await review.getByRole("radio").first().check();
      await review
        .getByRole("button", { name: "Use selected edition" })
        .click();
      await expect(
        review.getByRole("heading", {
          name: "Do these files contain the whole book?",
        }),
      ).toBeVisible();
      expect(plans).toBe(0);
      expect(errors).toEqual([]);
      return;
    }
    if (scenario === "conflict" || scenario === "unknown-conflict") {
      await expect(
        review.getByRole("link", { name: "Find another download" }),
      ).toHaveAttribute("href", "/books/book?tab=sources");
      await expect(
        review.getByRole("link", { name: "Review book metadata" }),
      ).toHaveAttribute("href", "/books/book?tab=manage");
      await expect(
        review.getByRole("button", { name: "Add to library" }),
      ).toHaveCount(0);
      if (scenario === "conflict")
        await expect(review.getByText("A Different Book")).toBeVisible();
      expect(plans).toBe(0);
      expect(errors).toEqual([]);
      return;
    }
    await expect(
      review.getByRole("button", { name: "Add to library" }),
    ).toBeDisabled();
    if (scenario === "stale-review" || scenario === "unavailable-review")
      expect(matchRequests).toBe(2);
    await page.screenshot({
      path: testInfo.outputPath("download-review-desktop.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath("download-review-mobile.png"),
      fullPage: true,
    });
    await expect(page.getByRole("button", { name: "View files" })).toHaveCount(
      0,
    );
    await expect(
      review.locator("dt").filter({ hasText: /^(Files|Library folder)$/ }),
    ).toHaveCount(0);
    if (files.length > 1) {
      const list = page.getByRole("list", { name: "Downloaded files" });
      await expect(list.getByText(files[0], { exact: true })).toBeVisible();
      await expect(list.getByRole("button", { name: "Preview" })).toHaveCount(
        files.length,
      );
    } else {
      await expect(
        page.getByRole("button", { name: "Preview file" }),
      ).toBeVisible();
    }
    await review.getByLabel("These files contain the complete book").check();
    await review.getByRole("button", { name: "Add to library" }).click();
    if (scenario === "retry") {
      await expect(
        page.getByText("Library temporarily unavailable"),
      ).toBeVisible();
      await review
        .getByRole("button", { name: "Retry import", exact: true })
        .click();
      expect(submissions[1]).toEqual(submissions[0]);
    }
    await expect(page.locator(".download-import-state")).toHaveText(
      "In library",
    );
    await expect(
      page.getByRole("link", { name: "Review next download →" }),
    ).toHaveAttribute(
      "href",
      "/organization/inspections?inspection=next-download",
    );
    expect(plans).toBe(1);
    expect(editions).toBe(
      scenario === "untagged" || scenario === "series-unidentified" ? 1 : 0,
    );
    expect(errors).toEqual([]);
  });
}

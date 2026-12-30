import fs from "node:fs";
import { test, emptyDiscoveryHome } from "../fixtures";

// Regenerates the README screenshots from demo data. Run with:
//   DOCS_SHOTS=1 npx playwright test -c playwright.ui.config.ts tests/ui/docs-screenshots.spec.ts
// Output goes to docs/images. Skipped in normal runs.
test.use({ serviceWorkers: "block" });
test.skip(!process.env.DOCS_SHOTS, "documentation screenshots only");

interface DemoBook {
  title: string;
  author: string;
  c1: string;
  c2: string;
  accent: string;
  ink: string;
  art: (accent: string, ink: string) => string;
}

const books: DemoBook[] = [
  {
    title: "The Long Tide",
    author: "Mara Ellison",
    c1: "#0c2238",
    c2: "#1f5370",
    accent: "#f2c166",
    ink: "#f7f1e3",
    art: (a) => `
      <circle cx="148" cy="132" r="22" fill="${a}" fill-opacity=".92"/>
      <path d="M0 210 Q50 194 100 208 T200 204 L200 300 L0 300 Z" fill="#081726"/>
      <path d="M0 228 Q55 214 110 228 T200 224 L200 300 L0 300 Z" fill="#102f47" fill-opacity=".85"/>
      <path d="M52 216 L60 144 L72 144 L80 216 Z" fill="#e8dfd1"/>
      <rect x="57" y="132" width="18" height="14" rx="2" fill="${a}"/>
      <polygon points="75,139 198,110 198,162" fill="${a}" fill-opacity=".18"/>
    `,
  },
  {
    title: "Salt and Iron",
    author: "Tomas Reyes",
    c1: "#231a18",
    c2: "#6b3a2c",
    accent: "#e8a55a",
    ink: "#f8ecdc",
    art: (a) => `
      <path d="M0 220 L48 158 L96 205 L146 138 L200 212 L200 300 L0 300 Z" fill="#140e0d"/>
      <path d="M0 242 L68 186 L130 230 L200 175 L200 300 L0 300 Z" fill="#2c1914" fill-opacity=".9"/>
      <circle cx="100" cy="130" r="34" fill="${a}" fill-opacity=".22"/>
      <circle cx="100" cy="130" r="22" fill="${a}" fill-opacity=".88"/>
    `,
  },
  {
    title: "Lantern Hill",
    author: "Ada Whitcombe",
    c1: "#1f152e",
    c2: "#4d2c59",
    accent: "#f7c96e",
    ink: "#faf0e6",
    art: (a) => `
      <circle cx="100" cy="154" r="56" fill="${a}" fill-opacity=".16"/>
      <rect x="86" y="128" width="28" height="44" rx="5" fill="${a}" fill-opacity=".9"/>
      <path d="M82 128 L100 112 L118 128 Z" fill="#1a1126"/>
      <path d="M0 226 Q100 182 200 228 L200 300 L0 300 Z" fill="#140c1f"/>
      <circle cx="42" cy="84" r="2" fill="#fff"/><circle cx="162" cy="96" r="2.2" fill="#fff"/>
      <circle cx="144" cy="68" r="1.5" fill="#fff"/><circle cx="62" cy="118" r="1.5" fill="#fff"/>
    `,
  },
  {
    title: "The Quiet Orbit",
    author: "J. R. Okafor",
    c1: "#0b1426",
    c2: "#1c3354",
    accent: "#7fd4c9",
    ink: "#eef7f5",
    art: (a) => `
      <ellipse cx="100" cy="164" rx="76" ry="22" transform="rotate(-18 100 164)" fill="none" stroke="${a}" stroke-width="2" stroke-opacity=".75"/>
      <circle cx="100" cy="164" r="34" fill="#183d59"/>
      <path d="M74 148 A34 34 0 0 1 132 174 A32 32 0 0 0 74 148 Z" fill="${a}" fill-opacity=".65"/>
      <circle cx="162" cy="144" r="6" fill="#f5d98c"/>
      <circle cx="38" cy="108" r="1.8" fill="#fff"/><circle cx="155" cy="96" r="1.6" fill="#fff"/>
      <circle cx="128" cy="222" r="2" fill="#fff"/><circle cx="54" cy="214" r="1.5" fill="#fff"/>
    `,
  },
  {
    title: "Winter Cartography",
    author: "Elin Strand",
    c1: "#182b33",
    c2: "#3b5f69",
    accent: "#e9d29c",
    ink: "#f4f7f7",
    art: (a) => `
      <circle cx="100" cy="168" r="54" fill="none" stroke="${a}" stroke-width="1.5" stroke-opacity=".6"/>
      <circle cx="100" cy="168" r="38" fill="none" stroke="${a}" stroke-width="1" stroke-dasharray="4 4" stroke-opacity=".5"/>
      <polygon points="100,104 110,168 100,232 90,168" fill="${a}" fill-opacity=".85"/>
      <polygon points="36,168 100,158 164,168 100,178" fill="#f4f7f7" fill-opacity=".75"/>
      <circle cx="100" cy="168" r="7" fill="#182b33" stroke="${a}" stroke-width="2"/>
    `,
  },
  {
    title: "Harbour Lights",
    author: "Mara Ellison",
    c1: "#12182b",
    c2: "#2c3d66",
    accent: "#f4b95a",
    ink: "#f6efe2",
    art: (a) => `
      <rect x="0" y="200" width="200" height="100" fill="#0b101d"/>
      <rect x="24" y="156" width="26" height="44" fill="#1a243d"/>
      <rect x="54" y="138" width="32" height="62" fill="#212d4a"/>
      <rect x="92" y="164" width="28" height="36" fill="#172038"/>
      <rect x="128" y="146" width="38" height="54" fill="#1e2a45"/>
      <rect x="62" y="150" width="6" height="8" fill="${a}"/><rect x="74" y="150" width="6" height="8" fill="${a}"/>
      <rect x="138" y="160" width="7" height="9" fill="${a}"/><rect x="150" y="174" width="7" height="9" fill="${a}"/>
      <rect x="64" y="210" width="16" height="3" fill="${a}" fill-opacity=".5"/>
      <rect x="136" y="218" width="22" height="3" fill="${a}" fill-opacity=".45"/>
    `,
  },
  {
    title: "A Map of Embers",
    author: "Priya Nair",
    c1: "#2e1114",
    c2: "#7d2824",
    accent: "#f7b249",
    ink: "#fff1de",
    art: (a) => `
      <path d="M100 110 C128 145 138 176 100 222 C62 176 72 145 100 110 Z" fill="${a}" fill-opacity=".85"/>
      <path d="M100 140 C115 162 118 182 100 208 C82 182 85 162 100 140 Z" fill="#fff1de" fill-opacity=".75"/>
      <circle cx="64" cy="128" r="3" fill="${a}"/><circle cx="142" cy="142" r="2.5" fill="${a}"/>
      <circle cx="132" cy="108" r="2" fill="#fff1de"/>
    `,
  },
  {
    title: "The Glass Orchard",
    author: "Tomas Reyes",
    c1: "#142e26",
    c2: "#2d6352",
    accent: "#f0c975",
    ink: "#f5f4ea",
    art: (a) => `
      <path d="M35 235 Q100 120 165 235" fill="none" stroke="${a}" stroke-width="2" stroke-opacity=".75"/>
      <path d="M55 235 Q100 145 145 235" fill="none" stroke="#f5f4ea" stroke-width="1.5" stroke-opacity=".5"/>
      <circle cx="100" cy="154" r="26" fill="${a}" fill-opacity=".28"/>
      <circle cx="82" cy="176" r="10" fill="${a}" fill-opacity=".85"/>
      <circle cx="118" cy="172" r="11" fill="#e89a54" fill-opacity=".85"/>
      <circle cx="100" cy="192" r="9" fill="${a}" fill-opacity=".7"/>
    `,
  },
  {
    title: "Northbound",
    author: "Ada Whitcombe",
    c1: "#1b2430",
    c2: "#485d75",
    accent: "#e8c47d",
    ink: "#f5f6f8",
    art: (a) => `
      <polygon points="100,118 156,226 44,226" fill="#101820"/>
      <polygon points="100,118 122,160 106,154 100,164 92,152 78,160" fill="#f5f6f8" fill-opacity=".9"/>
      <polygon points="48,154 90,226 6,226" fill="#192533"/>
      <polygon points="154,158 196,226 112,226" fill="#17222e"/>
      <circle cx="152" cy="108" r="14" fill="${a}" fill-opacity=".88"/>
    `,
  },
  {
    title: "Paper Kingdoms",
    author: "Elin Strand",
    c1: "#3a2518",
    c2: "#8a5c36",
    accent: "#f7dea6",
    ink: "#fdf6e9",
    art: (a) => `
      <path d="M36 226 L36 154 L66 132 L96 154 L96 226 Z" fill="#26170e"/>
      <path d="M84 226 L84 128 L114 104 L144 128 L144 226 Z" fill="#4f311b"/>
      <path d="M132 226 L132 162 L156 144 L180 162 L180 226 Z" fill="#2b1a10"/>
      <path d="M104 226 L104 184 A10 10 0 0 1 124 184 L124 226 Z" fill="${a}" fill-opacity=".85"/>
    `,
  },
  {
    title: "Ninth Meridian",
    author: "J. R. Okafor",
    c1: "#1f1d38",
    c2: "#4b4580",
    accent: "#f0c878",
    ink: "#f4f2fc",
    art: (a) => `
      <circle cx="100" cy="170" r="52" fill="none" stroke="${a}" stroke-width="2" stroke-opacity=".8"/>
      <ellipse cx="100" cy="170" rx="24" ry="52" fill="none" stroke="${a}" stroke-width="1.4" stroke-opacity=".7"/>
      <line x1="48" y1="170" x2="152" y2="170" stroke="${a}" stroke-width="1.4" stroke-opacity=".7"/>
      <line x1="56" y1="146" x2="144" y2="146" stroke="#fff" stroke-width="1" stroke-opacity=".4"/>
      <line x1="56" y1="194" x2="144" y2="194" stroke="#fff" stroke-width="1" stroke-opacity=".4"/>
    `,
  },
  {
    title: "The Last Archivist",
    author: "Priya Nair",
    c1: "#1c2620",
    c2: "#405949",
    accent: "#e8bf72",
    ink: "#f6f3e8",
    art: (a) => `
      <path d="M44 228 L44 152 A56 56 0 0 1 156 152 L156 228 Z" fill="#131c17" stroke="${a}" stroke-width="2" stroke-opacity=".7"/>
      <rect x="66" y="156" width="12" height="58" fill="${a}" fill-opacity=".75"/>
      <rect x="84" y="144" width="14" height="70" fill="#c98552" fill-opacity=".85"/>
      <rect x="104" y="152" width="12" height="62" fill="#8bb09a" fill-opacity=".8"/>
      <rect x="122" y="162" width="12" height="52" fill="${a}" fill-opacity=".6"/>
    `,
  },
  {
    title: "Fathom",
    author: "Mara Ellison",
    c1: "#081c29",
    c2: "#164d66",
    accent: "#8ee0db",
    ink: "#eaf9f8",
    art: (a) => `
      <circle cx="100" cy="170" r="64" fill="${a}" fill-opacity=".1"/>
      <circle cx="100" cy="170" r="42" fill="${a}" fill-opacity=".18"/>
      <circle cx="100" cy="170" r="20" fill="${a}" fill-opacity=".4"/>
      <path d="M0 198 Q50 176 100 198 T200 198 L200 300 L0 300 Z" fill="#06131c" fill-opacity=".85"/>
    `,
  },
  {
    title: "Cedar and Smoke",
    author: "Tomas Reyes",
    c1: "#291d16",
    c2: "#634330",
    accent: "#e8b974",
    ink: "#f9f1e6",
    art: (a) => `
      <polygon points="56,226 78,136 100,226" fill="#17100c"/>
      <polygon points="94,226 122,122 150,226" fill="#1f150f"/>
      <polygon points="134,226 158,154 182,226" fill="#140d0a"/>
      <path d="M20 120 Q80 96 140 124 T200 112" fill="none" stroke="${a}" stroke-width="6" stroke-opacity=".28" stroke-linecap="round"/>
    `,
  },
  {
    title: "Small Hours",
    author: "Ada Whitcombe",
    c1: "#141629",
    c2: "#333963",
    accent: "#f7d486",
    ink: "#f5f4fa",
    art: (a) => `
      <path d="M122 126 A38 38 0 1 0 122 202 A28 28 0 1 1 122 126 Z" fill="${a}" fill-opacity=".92"/>
      <circle cx="144" cy="144" r="2.5" fill="#fff"/><circle cx="158" cy="174" r="2" fill="#fff"/>
      <circle cx="52" cy="134" r="2" fill="#fff"/><circle cx="66" cy="204" r="1.8" fill="#fff"/>
    `,
  },
  {
    title: "The Understory",
    author: "Elin Strand",
    c1: "#11241c",
    c2: "#2c5441",
    accent: "#d9c27e",
    ink: "#f2f5ee",
    art: (a) => `
      <path d="M100 232 C100 185 84 150 62 124" fill="none" stroke="${a}" stroke-width="3" stroke-opacity=".8"/>
      <path d="M100 232 C100 185 118 150 140 124" fill="none" stroke="${a}" stroke-width="3" stroke-opacity=".8"/>
      <ellipse cx="72" cy="166" rx="18" ry="8" transform="rotate(-28 72 166)" fill="#5d9475" fill-opacity=".8"/>
      <ellipse cx="128" cy="166" rx="18" ry="8" transform="rotate(28 128 166)" fill="#5d9475" fill-opacity=".8"/>
      <ellipse cx="80" cy="196" rx="20" ry="9" transform="rotate(-22 80 196)" fill="${a}" fill-opacity=".65"/>
      <ellipse cx="120" cy="196" rx="20" ry="9" transform="rotate(22 120 196)" fill="${a}" fill-opacity=".65"/>
    `,
  },
];

function coverSvg(index: number) {
  const b = books[index % books.length];
  const words = b.title.split(" ");
  const shouldWrap = words.length > 2 || (words.length === 2 && b.title.length > 11);
  const mid = Math.ceil(words.length / 2);
  const titleLines = shouldWrap
    ? [words.slice(0, mid).join(" "), words.slice(mid).join(" ")]
    : [b.title];
  const startY = index === 0 ? 74 : titleLines.length === 1 ? 58 : 48;
  const fontSize = Math.max(...titleLines.map((l) => l.length)) > 11 ? 16 : 18;
  const titleMarkup = titleLines
    .map(
      (line, i) =>
        `<text x="104" y="${startY + i * 22}" text-anchor="middle" font-family="Lato, sans-serif" font-size="${fontSize}" font-weight="900" letter-spacing="0.5" fill="${b.ink}">${line.toUpperCase()}</text>`,
    )
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300" viewBox="0 0 200 300">
    <defs>
      <linearGradient id="bg${index}" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${b.c1}"/>
        <stop offset="100%" stop-color="${b.c2}"/>
      </linearGradient>
      <linearGradient id="spine${index}" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#000" stop-opacity=".42"/>
        <stop offset="8%" stop-color="#fff" stop-opacity=".14"/>
        <stop offset="14%" stop-color="#000" stop-opacity=".12"/>
        <stop offset="100%" stop-color="#000" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <rect width="200" height="300" fill="url(#bg${index})"/>
    ${b.art(b.accent, b.ink)}
    <rect x="0" y="0" width="200" height="96" fill="#000" fill-opacity=".18"/>
    <rect x="0" y="246" width="200" height="54" fill="#000" fill-opacity=".28"/>
    ${titleMarkup}
    <text x="104" y="274" text-anchor="middle" font-family="Lato, sans-serif" font-size="11" font-weight="700" letter-spacing="2.2" fill="${b.accent}">${b.author.toUpperCase()}</text>
    <rect width="200" height="300" fill="url(#spine${index})"/>
  </svg>`;
}

const shows = [
  "The Night Ferry", "Kettle and Quill", "Field Notes", "Small Histories",
  "Second Draft", "Orbit Weekly", "The Long Walk Home", "Overheard",
  "Bread and Weather", "Low Tide", "Paper Trails", "The Back Row",
  "Common Ground", "After the Bell",
];
const hosts = ["Mara Ellison", "Harbour Audio", "Tomas Reyes", "Northlight", "Ada Whitcombe"];

function showSvg(index: number) {
  const b = books[(index * 5 + 2) % books.length];
  const lines = shows[index].split(" ").reduce<string[]>((all, word) => {
    const last = all[all.length - 1];
    if (last && `${last} ${word}`.length < 11) all[all.length - 1] = `${last} ${word}`;
    else all.push(word);
    return all;
  }, []);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300" viewBox="0 0 200 200">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${b.c2}"/><stop offset="100%" stop-color="${b.c1}"/>
    </linearGradient></defs>
    <rect width="200" height="200" fill="url(#g)"/>
    ${[...Array(9)].map((_, i) => {
      const height = 14 + ((index * 7 + i * 13) % 42);
      return `<rect x="${20 + i * 18}" y="${184 - height}" width="8" height="${height}" rx="4" fill="${b.accent}" fill-opacity="${0.35 + (i % 3) * 0.25}"/>`;
    }).join("")}
    ${lines.map((line, i) => `<text x="18" y="${42 + i * 27}" font-family="Lato, sans-serif" font-size="25" font-weight="900" fill="${b.ink}">${line}</text>`).join("")}
  </svg>`;
}

test("documentation screenshots", async ({ page }) => {
  test.setTimeout(180_000);
  // Skip the opening animation.
  await page.addInitScript(() => {
    if (location.protocol.startsWith("http"))
      sessionStorage.setItem("bookadarr:opened", "1");
  });
  const epubBuf = fs.readFileSync("/tmp/demo.epub");
  const wavBuf = fs.readFileSync("/tmp/demo.wav");
  const libraryId = "11111111-1111-4111-8111-111111111111";
  const works = books.map((b, i) => ({
    id: `book-${i}`,
    title: b.title,
    authors: [b.author],
    library_id: libraryId,
    cover_url: `/demo-cover/${i}.svg`,
    description:
      i === 0
        ? "On a windswept northern headland, cartographer Clara discovers that the lighthouse beam has begun pausing over an uncharted shoal. Armed with her grandfather's brass compass and a weathered admiralty chart, she sets out before the autumn gales close the harbour."
        : `${b.title} by ${b.author}.`,
    series_name: i === 0 ? "North Sea Chronicles" : undefined,
    series_position: i === 0 ? "1" : undefined,
    availability: {
      owned: true,
      ebook: i % 3 !== 1,
      audio: i % 2 === 0,
      stale: false,
    },
  }));

  await page.route("**/demo-cover/*.svg", (route) => {
    const index = Number(route.request().url().match(/(\d+)\.svg/)![1]);
    return route.fulfill({ contentType: "image/svg+xml", body: coverSvg(index) });
  });

  await page.route("**/demo-show/*.svg", (route) => {
    const index = Number(route.request().url().match(/(\d+)\.svg/)![1]);
    return route.fulfill({ contentType: "image/svg+xml", body: showSvg(index) });
  });
  const podcast = (i: number) => ({
    id: `show-${i}`,
    feed_url: `https://example.com/${i}.xml`,
    title: shows[i],
    author: hosts[i % hosts.length],
    artwork_url: `/demo-show/${i}.svg`,
  });
  const episode = (i: number, title: string, fraction: number) => ({
    id: `episode-${i}-${title.length}`,
    title,
    description: "A quiet half hour on the places, people and small decisions behind this week's story.",
    artwork_url: `/demo-show/${i}.svg`,
    duration: 1900 + i * 240,
    published_at: `2026-12-${20 - i}T07:00:00Z`,
    podcast_id: `show-${i}`,
    podcast_title: shows[i],
    seconds: fraction * (1900 + i * 240),
    fraction,
  });
  const download = (i: number, progress: number | null) => ({
    id: `request-${i}`,
    work_id: `book-${i}`,
    work_title: books[i].title,
    authors: [books[i].author],
    cover_url: `/demo-cover/${i}.svg`,
    description: "Ebook edition",
    approval_status: "approved",
    reasons: [{ label: "Your request" }],
    can_open_book: true,
    created_at: "2026-12-20T09:00:00Z",
    specification: { mode: "ebook" },
    targets: [
      {
        slot: "ebook",
        state: "wanted",
        message: progress === null ? "Searching" : "Downloading selected release",
        progress,
        attempt_state: progress === null ? null : "downloading",
        attempt_id: progress === null ? null : `attempt-${i}`,
        next_action: progress === null ? null : "downloads",
        selection_status: progress === null ? "searching" : null,
        download_speed: progress === null ? null : 2_400_000,
        eta_seconds: progress === null ? null : Math.round(700 * (1 - progress)),
      },
    ],
  });

  await page.route("**/api/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;

    if (path === "/api/reader/assets/demo-ebook/file") {
      return route.fulfill({
        status: 200,
        contentType: "application/epub+zip",
        body: epubBuf,
      });
    }
    if (path.startsWith("/api/listen/assets/demo-audio/tracks/")) {
      return route.fulfill({
        status: 200,
        contentType: "audio/wav",
        body: wavBuf,
      });
    }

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
        csrf_token: "test",
      };
    else if (path.startsWith("/api/discovery/related/"))
      data = {
        items: works.slice(1, 11).map((work) => ({
          book: {
            provider: "hardcover",
            external_id: work.id,
            title: work.title,
            authors: work.authors,
            cover_url: work.cover_url,
          },
          work,
        })),
      };
    else if (path === "/api/discovery/home")
      data = {
        ...emptyDiscoveryHome(),
        layout: { order: ["library", "podcasts"], hidden: ["trending", "upcoming", "new-releases"] },
      };
    else if (path === "/api/discovery/library")
      data = {
        title: "Recent library additions", attribution: "Your library",
        page: 1, status: "ready", has_more: false, stale: false,
        items: works.slice(0, 12).map((work) => ({ work, book: work })),
      };
    else if (path === "/api/discovery/collections") data = emptyDiscoveryHome().index;
    else if (path.startsWith("/api/podcasts/episodes/")) {
      if (path.endsWith("/audio"))
        return route.fulfill({ contentType: "audio/wav", body: wavBuf });
      if (path.endsWith("/artwork"))
        return route.fulfill({ contentType: "image/svg+xml", body: showSvg(0) });
      const item = episode(0, "Crossing in the dark", 0);
      data = {
        asset_id: "podcast:" + item.id, podcast_id: item.podcast_id,
        title: item.title, authors: [item.podcast_title], cover_url: item.artwork_url,
        work_id: null, progress: null,
        tracks: [{ index: 0, src: path + "/audio", chapters: [], duration: item.duration, format: "wav" }],
      };
    }
    else if (path === "/api/podcasts")
      data = {
        following: [0, 1, 4, 6, 9].map(podcast),
        started: [episode(1, "The letter in the biscuit tin", 0.4)],
        fresh: [
          episode(0, "Crossing in the dark", 0),
          episode(4, "Killing your favourite chapter", 0),
          episode(6, "Eleven miles before breakfast", 0),
        ],
      };
    else if (path === "/api/podcasts/discover")
      data = {
        categories: ["Books", "Arts", "Business", "Comedy", "Education", "Fiction", "Health & Fitness", "History", "Kids & Family", "Leisure", "Music", "News", "Religion & Spirituality", "Science", "Society & Culture", "Sports", "Technology", "True Crime", "TV & Film"],
        suggested: [{ category: "Books", items: [2, 3, 5, 7, 8, 10, 11, 12].map(podcast) }],
        popular: shows.map((_, i) => podcast(i)),
      };
    else if (path === "/api/requests")
      data = {
        items: [download(3, 0.62), download(6, 0.18), download(9, null)],
        total: 3,
        offset: 0,
        limit: 10,
      };
    else if (path === "/api/setup/onboarding") data = { status: "completed" };
    else if(path === "/api/requests/counts") data = {active:3,downloading:2,waiting:1};
    else if(path === "/api/application/release") data={installed_version:"1.1.4-dev.117+demo",latest_version:"Build 117",status:"checked",update_available:false,updater_ready:false,install_status:"idle"};
    else if (path === "/api/library/libraries")
      data = [{ id: libraryId, name: "My books" }];
    else if (path === "/api/library/books")
      data = { items: works, total: works.length, offset: 0, limit: 40 };
    else if (path === "/api/catalog/works/book-0") data = works[0];
    else if (path === "/api/metadata/works/book-0")
      data = {
        sources: [{ provider: "hardcover", external_id: "1", book: works[0], series: [] }],
        versions_total: 2,
        versions: [],
        cover_choices: [],
        fields: {},
      };
    else if (path === "/api/metadata/books/hardcover/1/reader-details")
      data = {
        external_id: "1",
        rating: 4.5,
        ratings_count: 842,
        authors: [],
        reviews: [],
        related: works.slice(1, 8).map((w, idx) => ({
          provider: "hardcover",
          external_id: String(idx + 2),
          title: w.title,
          authors: w.authors,
          cover_url: w.cover_url,
        })),
      };
    else if (path === "/api/reader/works/book-0/ebook")
      data = {
        asset_id: "demo-ebook",
        work_id: "book-0",
        title: "The Long Tide",
        authors: ["Mara Ellison"],
        cover_url: "/demo-cover/0.svg",
        format: "epub",
        filename: "the-long-tide.epub",
        size: epubBuf.length,
        progress: {
          cfi: null,
          fraction: 0.18,
          chapter: "Chapter 1: The Lantern at Low Water",
          updated_at: "2026-12-01T18:30:00Z",
        },
      };
    else if (path === "/api/reader/assets/demo-ebook")
      data = {
        asset_id: "demo-ebook",
        work_id: "book-0",
        title: "The Long Tide",
        authors: ["Mara Ellison"],
        cover_url: "/demo-cover/0.svg",
        format: "epub",
        filename: "the-long-tide.epub",
        size: epubBuf.length,
        progress: {
          cfi: null,
          fraction: 0.18,
          chapter: "Chapter 1: The Lantern at Low Water",
          updated_at: "2026-12-01T18:30:00Z",
        },
      };
    else if (path === "/api/listen/works/book-0/audio" || path === "/api/listen/assets/demo-audio")
      data = {
        asset_id: "demo-audio",
        work_id: "book-0",
        title: "The Long Tide",
        authors: ["Mara Ellison"],
        cover_url: "/demo-cover/0.svg",
        tracks: [
          {
            index: 0,
            filename: "The Long Tide.m4b",
            format: "m4b",
            size: 284000000,
            duration: 34200,
            chapters: [
              { title: "1. The Harbour Wall", start: 0, end: 2400 },
              { title: "2. Salt and Iron", start: 2400, end: 5200 },
              { title: "3. The Lantern at Low Water", start: 5200, end: 8900 },
              { title: "4. Charts of the Outer Reach", start: 8900, end: 13200 },
              { title: "5. Crossing the Bar", start: 13200, end: 17800 },
            ],
          },
        ],
        progress: {
          cfi: "track:0@6420",
          fraction: 0.19,
          chapter: "3. The Lantern at Low Water",
          updated_at: "2026-12-01T19:15:00Z",
        },
      };
    else if (path.includes("/acquisition/preferences/"))
      data = { effective: { desired_media: "both" } };
    else if (path === "/api/metadata/account")
      data = {
        configured: true,
        enabled: true,
        status: "connected",
        last_error: null,
        last_success_at: new Date().toISOString(),
      };
    else if (path === "/api/reading-accounts/subscriptions") data = [];
    else if (path === "/api/reading-accounts/hardcover-shelves")
      data = [
        { external_id: "1", name: "Want to Read", count: 42 },
        { external_id: "2", name: "Currently Reading", count: 3 },
        { external_id: "3", name: "Read", count: 118 },
        { external_id: "4", name: "Paused", count: 2 },
        { external_id: "5", name: "Did Not Finish", count: 5 },
      ];
    else if (path === "/api/metadata/hardcover-lists")
      data = { items: [], next_cursor: null };
    return route.fulfill({ json: data });
  });

  const out = "../../docs/images/";

  // 1. Desktop Library
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.goto("/library");
  await page.waitForSelector(".book-card");
  await page.waitForTimeout(3000);
  await page.screenshot({ path: `${out}library.png` });

  // 2. Desktop Book Detail
  await page.goto("/books/book-0");
  await page.waitForSelector(".nn-book-actions");
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${out}book-detail.png` });

  // 3. Desktop Built-in Ebook Reader
  await page.goto("/read/demo-ebook");
  await page.waitForTimeout(1800);
  await page.screenshot({ path: `${out}ebook-reader.png` });

  // 4. Desktop Built-in Audiobook Player
  await page.goto("/listen/demo-audio");
  await page.waitForTimeout(1200);
  await page.locator('[role="alert"] button').click({timeout:300}).catch(() => {});
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${out}audiobook-player.png` });

  // Podcasts, Downloads and Settings, then the smaller pictures in the guides
  await page.goto("/discover?view=podcasts");
  await page.waitForSelector(".podcast-grid img");
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${out}podcast-discover.png` });
  await page.setViewportSize({ width: 1280, height: 720 });
  for (const [name, path] of [
    ["11-library", "/library"],
    ["12-book", "/books/book-0"],
    ["13-reader", "/read/demo-ebook"],
    ["14-player", "/listen/demo-audio"],
    ["15-general", "/settings#display"],
    ["themes", "/settings#appearance"],
    ["16-podcasts", "/podcasts"],
    ["17-podcast-discover", "/discover?view=podcasts"],
    ["18-downloads", "/requests"],
    ["25-updates", "/settings#updates"],
  ]) {
    await page.goto("about:blank");
    await page.goto(path);
    await page.waitForTimeout(3000);
    await page.locator('[role="alert"] button').click({ timeout: 300 }).catch(() => {});
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.screenshot({ path: `${out}guide/${name}.png` });
  }

  await page.goto("/discover");
  await page.waitForSelector(".discovery-shelf img");
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${out}guide/19-discover.png` });
  await page.locator(".topbar .layout-menu > summary").click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}guide/20-view.png` });
  await page.locator(".topbar .layout-menu-shelves").click();
  await page.waitForSelector(".discover-customizer");
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}guide/21-shelves.png` });
  await page.goto("/podcasts");
  const save = page.getByRole("button", { name: "Save offline: Crossing in the dark" });
  await save.scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}guide/22-save.png` });
  await save.click();
  await page.getByRole("heading", { name: "On this device" }).waitFor();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}guide/23-saved.png` });
  await page.context().setOffline(true);
  await page.getByRole("heading", { name: "Following", exact: true }).waitFor({ state: "hidden" });
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}guide/24-offline.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${out}offline-mobile.png` });
  await page.context().setOffline(false);

  // 5. Mobile Library
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/library");
  await page.waitForSelector(".book-card");
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${out}library-mobile.png` });

  // 6. Mobile Audiobook Player
  await page.goto("/listen/demo-audio");
  await page.waitForTimeout(1000);
  await page.locator('[role="alert"] button').click().catch(() => {});
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${out}audiobook-player-mobile.png` });

  // 7. Mobile Ebook Reader
  await page.goto("/read/demo-ebook");
  await page.waitForTimeout(1800);
  await page.screenshot({ path: `${out}ebook-reader-mobile.png` });

  // 8. Mobile Podcasts and Settings
  for (const [name, path] of [
    ["podcast-discover-mobile", "/discover?view=podcasts"],
    ["settings-mobile", "/settings"],
  ]) {
    await page.goto(path);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${out}${name}.png` });
  }
});

import { useState } from "react";
export const GENRES = [
  {
    slug: "romance",
    label: "Romance",
    bg: "linear-gradient(135deg, #9b2c4e, #661932)",
  },
  {
    slug: "mystery",
    label: "Mystery",
    bg: "linear-gradient(135deg, #4b478b, #2a2757)",
  },
  {
    slug: "fantasy",
    label: "Fantasy",
    bg: "linear-gradient(135deg, #1e605b, #113936)",
  },
  {
    slug: "science-fiction",
    label: "Sci-Fi",
    bg: "linear-gradient(135deg, #2551a8, #142f69)",
  },
  {
    slug: "crime",
    label: "Crime",
    bg: "linear-gradient(135deg, #756252, #473b31)",
  },
  {
    slug: "horror",
    label: "Horror",
    bg: "linear-gradient(135deg, #3c414f, #20232b)",
  },
  {
    slug: "thriller",
    label: "Thriller",
    bg: "linear-gradient(135deg, #872329, #4c1114)",
  },
  {
    slug: "history",
    label: "History",
    bg: "linear-gradient(135deg, #736835, #453d1d)",
  },
] as const;
export function GenreStack({
  covers,
  square = false,
}: {
  covers: string[];
  square?: boolean;
}) {
  const [failed, setFailed] = useState<string[]>([]);
  const images = [...new Set(covers)]
    .filter((url) => url && !failed.includes(url))
    .slice(0, 3);
  if (!images.length)
    return <span className="nn-genre-placeholder" aria-hidden="true" />;
  return (
    <span
      className={square ? "nn-genre-stack show-stack" : "nn-genre-stack"}
      aria-hidden="true"
    >
      {images.map((src, n) => (
        <img
          key={src}
          className="nn-genre-cover"
          data-n={n + 3 - images.length}
          src={src}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed((old) => [...old, src])}
        />
      ))}
    </span>
  );
}

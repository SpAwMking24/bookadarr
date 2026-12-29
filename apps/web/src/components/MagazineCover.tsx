import { useState } from "react";
import { Newspaper } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { plainRequest } from "../api/readingApps";
import { coverImage } from "../coverImages";

type Saved = {
  publication: string;
  title: string;
  cover?: string;
};

export default function Cover({
  issue,
  name,
  localOnly = false,
}: {
  localOnly?: boolean;
  issue?: { title?: string; label?: string; cover?: string; file?: string };
  name: string;
}) {
  const saved = useQuery({
    queryKey: ["magazines", "saved"],
    queryFn: () => plainRequest<Saved[]>("/magazines"),
  });
  const [failed, setFailed] = useState<string[]>([]);
  const wanted = issue?.file || issue?.title || "";
  const dated = /^(\d{4}-\d\d(-\d\d)?|Issue \d+)$/.test(wanted);
  // The publisher's cover, then page 1 of your copy, then page 1 of a free scan.
  const covers = [
    issue?.cover ? coverImage(issue.cover) : "",
    saved.data?.find(
      (i) =>
        i.publication.toLowerCase() === name.toLowerCase() &&
        i.title === wanted,
    )?.cover,
    dated && !localOnly
      ? "/api/magazines/search/cover?" +
        new URLSearchParams({ publication: name, issue: wanted })
      : "",
  ].filter((url): url is string => !!url);
  const src = covers.find((url) => !failed.includes(url)) ?? covers[0];
  return (
    <span className="mag-cover">
      <span className="earth-issue" aria-hidden="true">
        <span>{name === "The Earth Observer" ? "NASA" : "MAGAZINE"}</span>
        <strong>{name}</strong>
        <span>{issue?.label || issue?.title}</span>
      </span>
      {src && (
        <img
          key={src}
          loading="lazy"
          referrerPolicy="no-referrer"
          alt=""
          src={src}
          hidden={failed.includes(src)}
          onError={() => setFailed((old) => [...old, src])}
        />
      )}
      <Newspaper className="result-medium" aria-hidden="true" />
    </span>
  );
}

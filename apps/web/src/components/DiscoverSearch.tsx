import SectionSearch from "../components/SectionSearch";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Search } from "lucide-react";
import BookSearchInput from "./BookSearchInput";
import { searchUrl } from "./SearchFormatTabs";
import { SearchTypes, useScope } from "./SearchScope";

export default function DiscoverSearch({
  initial = "",
  inline = false,
}: {
  initial?: string;
  inline?: boolean;
}) {
  const navigate = useNavigate();
  const [q, setQ] = useState(initial);
  const { selected, available } = useScope();
  const books = selected.includes("ebook") || selected.includes("audio");
  const form = (
    <form
      className={inline ? "search" : undefined}
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        if (q.trim()) navigate(searchUrl(q));
      }}
    >
      <Search size={22} aria-hidden="true" />
      {books ? (
        <BookSearchInput
          aria-label={
            "Search books or authors" +
            (selected.includes("magazines") ? ", magazines" : "") +
            (selected.includes("podcasts") ? " and podcasts" : "")
          }
          placeholder={
            selected.length === available.length
              ? "Search all formats"
              : "Search selected formats"
          }
          provider={selected.includes("ebook") ? "automatic" : "audible"}
          maxLength={300}
          value={q}
          onValue={setQ}
        />
      ) : (
        <input
          type="search"
          aria-label="Search selected formats"
          placeholder="Search selected formats"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          maxLength={300}
        />
      )}
      <SearchTypes />
      <button type="submit" className="hero-button solid" disabled={!q.trim()}>
        Search
      </button>
    </form>
  );
  return inline ? (
    form
  ) : (
    <SectionSearch>
      <section className="discover-search" aria-label="Search formats">
        {form}
      </section>
    </SectionSearch>
  );
}

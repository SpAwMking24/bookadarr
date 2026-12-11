import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Search } from "lucide-react";
import SuggestInput, { suggestDiscover } from "./SuggestInput";
import { searchUrl } from "./SearchFormatTabs";

export default function DiscoverSearch() {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  return (
    <section className="discover-search" aria-label="Find a book">
      <form
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          if (q.trim()) navigate(searchUrl(q));
        }}
      >
        <Search size={22} aria-hidden="true" />
        <SuggestInput
          suggest={suggestDiscover}
          aria-label="Search books or authors"
          placeholder="Search books or audiobooks by title or author"
          maxLength={300}
          value={q}
          onValue={setQ}
        />
        <button
          type="submit"
          className="hero-button solid"
          disabled={!q.trim()}
        >
          Search
        </button>
      </form>
    </section>
  );
}

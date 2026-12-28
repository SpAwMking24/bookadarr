import { Link } from "react-router-dom";
import { useState } from "react";
import { FilterSearch } from "../components/SectionSearch";
import { BookCard, Empty, Loading, Notice } from "../components";
import { useFavouriteBooks } from "../hooks/useFavourites";
import "../library-lean.css";

export default function Favourites() {
  const { list, books } = useFavouriteBooks();
  const [text, setText] = useState("");
  const all = Array.isArray(books.data?.items) ? books.data!.items : [];
  const items = all.filter((book) =>
    [book.title, ...(book.authors || [])]
      .join(" ")
      .toLowerCase()
      .includes(text.trim().toLowerCase()),
  );
  const pending = list.isPending || (!!list.data && books.isPending);
  return (
    <section className="favourites-page">
      <FilterSearch label="Search favourites" value={text} change={setText} />
      <div className="library-shelf-head">
        <h1>Favourites</h1>
        {!!items.length && (
          <span className="muted">
            {items.length} {items.length === 1 ? "book" : "books"}
          </span>
        )}
      </div>
      <Notice error={list.error || books.error} />
      {pending && <Loading />}
      {!pending && !!all.length && !items.length && (
        <p role="status">No matching favourites.</p>
      )}
      {!pending && !all.length && (
        <Empty title="No favourites yet">
          Tap the heart on a book to keep it here.{" "}
          <Link to="/discover">Find books</Link>
        </Empty>
      )}
      {!!items.length && (
        <div className="book-grid library-grid">
          {items.map((work) => (
            <BookCard key={work.id} work={work} to={`/books/${work.id}`} />
          ))}
        </div>
      )}
    </section>
  );
}

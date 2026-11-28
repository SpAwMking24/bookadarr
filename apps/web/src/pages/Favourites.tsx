import { Link } from "react-router-dom";
import { BookCard, Empty, Loading, Notice } from "../components";
import { useFavouriteBooks } from "../hooks/useFavourites";
import "../library-lean.css";

export default function Favourites() {
  const { list, books } = useFavouriteBooks();
  const items = Array.isArray(books.data?.items) ? books.data!.items : [];
  const pending = list.isPending || (!!list.data && books.isPending);
  return (
    <section className="favourites-page">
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
      {!pending && !items.length && (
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

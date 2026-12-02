import { Link } from "react-router-dom";
import { WifiOff } from "lucide-react";
import BookCover from "./BookCover";
import { Empty } from "../components";
import { useAudioPlayer } from "./AudioPlayerContext";
import { useOfflineBooks } from "../offline/offlineStore";

/** The Library bookshelf while offline: the books saved on this device, in the same grid. */
export default function OfflineShelf({
  q,
  medium,
}: {
  q: string;
  medium: "any" | "ebook" | "audio";
}) {
  const player = useAudioPlayer();
  const needle = q.trim().toLowerCase();
  const books = useOfflineBooks().filter(
    (book) =>
      (medium === "any" || book.medium === medium) &&
      (!needle ||
        `${book.title} ${book.authors.join(" ")}`.toLowerCase().includes(needle)),
  );
  return (
    <section aria-label="Library books">
      <p role="status" className="muted">
        <WifiOff size={14} aria-hidden="true" /> You are offline. Showing books
        saved on this device.
      </p>
      {books.length ? (
        <div className="book-grid library-grid">
          {books.map((book) => {
            const cover = (
              <>
                <BookCover title={book.title} cover={book.coverUrl} actions={false} />
                <h3 title={book.title}>{book.title}</h3>
                <p>{book.authors.join(", ") || "Author unknown"}</p>
              </>
            );
            return book.medium === "ebook" ? (
              <Link
                key={book.assetId}
                className="book-card"
                to={`/read/${book.assetId}`}
                aria-label={`Read ${book.title}`}
              >
                {cover}
              </Link>
            ) : (
              <button
                key={book.assetId}
                type="button"
                className="book-card"
                aria-label={`Play ${book.title}`}
                onClick={() =>
                  void player.openBook(book.assetId, {
                    autoplay: true,
                    openSheet: true,
                  })
                }
              >
                {cover}
              </button>
            );
          })}
        </div>
      ) : (
        <Empty title="No saved books to show">
          Save a book offline from its page while you are connected.
        </Empty>
      )}
    </section>
  );
}

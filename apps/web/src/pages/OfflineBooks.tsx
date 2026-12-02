import { Link } from "react-router-dom";
import { BookOpen, Headphones, Trash2, WifiOff } from "lucide-react";
import { Empty } from "../components";
import { useAudioPlayer } from "../components/AudioPlayerContext";
import {
  formatBytes,
  removeOffline,
  useOfflineBooks,
} from "../offline/offlineStore";
import { useOnline } from "../offline/useOnline";
import "../library-lean.css";

export default function OfflineBooks() {
  const books = useOfflineBooks();
  const online = useOnline();
  const player = useAudioPlayer();
  const total = books.reduce((sum, book) => sum + book.bytes, 0);
  return (
    <section className="favourites-page">
      <div className="library-shelf-head">
        <h1>Offline</h1>
        {!!books.length && (
          <span className="muted">
            {books.length} {books.length === 1 ? "book" : "books"} ·{" "}
            {formatBytes(total)}
          </span>
        )}
      </div>
      {!online && (
        <p role="status" className="muted">
          <WifiOff size={14} aria-hidden="true" /> You are offline. Saved books
          still open.
        </p>
      )}
      {!books.length && (
        <Empty title="Nothing saved yet">
          Open a book and choose Save ebook offline or Save audio offline.{" "}
          <Link to="/library">Go to library</Link>
        </Empty>
      )}
      <div className="offline-list">
        {books.map((book) => (
          <article key={book.assetId} className="offline-row panel">
            {book.coverUrl && (
              <img src={book.coverUrl} alt="" className="offline-cover" />
            )}
            <div className="offline-meta">
              <h3>{book.title}</h3>
              <p className="muted">
                {book.authors.join(", ") || "Author unknown"} ·{" "}
                {book.medium === "ebook" ? "Ebook" : "Audiobook"} ·{" "}
                {formatBytes(book.bytes)}
              </p>
            </div>
            <div className="offline-actions">
              {book.medium === "ebook" ? (
                <Link className="nn-pill-btn" to={`/read/${book.assetId}`}>
                  <BookOpen size={16} aria-hidden="true" /> Read
                </Link>
              ) : (
                <button
                  type="button"
                  className="nn-pill-btn"
                  onClick={() =>
                    void player.openBook(book.assetId, {
                      autoplay: true,
                      openSheet: true,
                    })
                  }
                >
                  <Headphones size={16} aria-hidden="true" /> Play
                </button>
              )}
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove ${book.title} from offline`}
                onClick={() => void removeOffline(book.assetId)}
              >
                <Trash2 size={16} aria-hidden="true" />
              </button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

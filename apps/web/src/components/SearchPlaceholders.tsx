import "./search-placeholders.css";

export function PlaceholderCard() {
  return (
    <div className="pending-cover" aria-hidden="true">
      <span />
      <span />
      <span />
    </div>
  );
}

export default function SearchPlaceholders() {
  return (
    <div
      className="explore-books pending-results"
      role="status"
      aria-label="Loading results"
    >
      {Array.from({ length: 6 }, (_, i) => (
        <PlaceholderCard key={i} />
      ))}
    </div>
  );
}

import { coverImage } from "../coverImages";

export default function Cover({
  issue,
  name,
}: {
  issue?: { title?: string; label?: string; cover?: string };
  name: string;
}) {
  return (
    <span className="mag-cover">
      <span className="earth-issue" aria-hidden="true">
        <span>{name === "The Earth Observer" ? "NASA" : "MAGAZINE"}</span>
        <strong>{name}</strong>
        <span>{issue?.label || issue?.title}</span>
      </span>
      {issue?.cover && (
        <img
          key={issue.cover}
          loading="lazy"
          referrerPolicy="no-referrer"
          alt=""
          src={coverImage(issue.cover)}
          onError={(e) => (e.currentTarget.hidden = true)}
        />
      )}
    </span>
  );
}

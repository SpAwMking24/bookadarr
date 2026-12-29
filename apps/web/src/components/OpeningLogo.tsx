import { useEffect, useState } from "react";
import { BookOpen, Headphones, Newspaper, Podcast } from "lucide-react";
import "./opening-logo.css";
import { readDisplayPreferences } from "../displayPreferences";

const key = "bookadarr:opened";

function shouldPlay() {
  try {
    if (!readDisplayPreferences().openingAnimation) return false;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches)
      return false;
    // Once per opening: a refresh or a return from signing in does not replay it.
    if (sessionStorage.getItem(key)) return false;
    sessionStorage.setItem(key, "1");
    return true;
  } catch {
    return false;
  }
}

const play = shouldPlay();

/** Logo drawn over the app while it loads behind. It never delays loading. */
export default function OpeningLogo() {
  const [visible, setVisible] = useState(play);
  useEffect(() => {
    if (!visible) return;
    const timer = setTimeout(() => setVisible(false), 7400);
    return () => clearTimeout(timer);
  }, [visible]);
  if (!visible) return null;
  return (
    <div
      className="opening-logo"
      aria-hidden="true"
      onClick={() => setVisible(false)}
    >
      <OpeningMark />
      <div className="opening-kinds">
        <span>
          <BookOpen size={20} /> Ebook
        </span>
        <span>
          <Headphones size={20} /> Audiobook
        </span>
        <span>
          <Podcast size={20} /> Podcast
        </span>
        <span>
          <Newspaper size={20} /> Magazine
        </span>
      </div>
      <span className="opening-name">Bookadarr</span>
    </div>
  );
}

function OpeningMark() {
  return (
    <svg viewBox="80 50 352 384">
      <path
        className="opening-band"
        pathLength={1}
        d="M118 246V212a138 138 0 0 1 276 0v34"
      />
      <rect
        className="opening-cup"
        x="96"
        y="220"
        width="44"
        height="70"
        rx="18"
      />
      <rect
        className="opening-cup"
        x="372"
        y="220"
        width="44"
        height="70"
        rx="18"
      />
      <path
        className="opening-page left"
        d="M256 410c-28-24-66-32-112-26v-70c46-6 84 2 112 26z"
      />
      <path
        className="opening-page right"
        d="M256 410c28-24 66-32 112-26v-70c-46-6-84 2-112 26z"
      />
      <path className="opening-play" d="M238 186l56 32-56 32z" />
    </svg>
  );
}

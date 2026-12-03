/** Small monochrome icons for Results. Decorative when the control already has text. */

type IconName =
  | "search"
  | "nodes"
  | "star"
  | "shield"
  | "chart"
  | "flask"
  | "bookmark"
  | "clock"
  | "archive"
  | "trash"
  | "refresh"
  | "check"
  | "caution";

const PATHS: Record<IconName, string> = {
  search: "M7 3.2a3.6 3.6 0 1 1 0 7.2 3.6 3.6 0 0 1 0-7.2z M9.6 9.6 12.8 12.8",
  nodes: "M3.2 3.4h3v3h-3z M9.8 3.4h3v3h-3z M6.5 9.6h3v3h-3z M6.2 4.9h3.6 M8 6.4v3.2",
  star: "M8 2.6 9.4 6.1h3.6L10.2 8.3l.9 3.4L8 9.6 4.9 11.7l.9-3.4L3 6.1h3.6z",
  shield: "M8 2.3 12.4 4v4.1c0 2.7-1.8 4.5-4.4 5.5C5.4 12.6 3.6 10.8 3.6 8.1V4z",
  chart: "M3 12.6h10 M4.6 10.2 6.6 7.4 8.6 9 11.4 4.6",
  flask: "M6.4 2.6h3.2 M7.2 2.6v4.1L4.6 12.4h6.8L8.8 6.7V2.6",
  bookmark: "M5 2.6h6v10.6L8 11.2 5 13.2z",
  clock: "M8 2.7a5.3 5.3 0 1 1 0 10.6A5.3 5.3 0 0 1 8 2.7z M8 4.6V8l2.3 1.5",
  archive: "M3.2 3.8h9.6v2.1H3.2z M4.2 5.9v6.8h7.6V5.9 M6.5 8.4h3",
  trash: "M4 4.5h8 M6.3 4.5V3.3h3.4v1.2 M5.2 4.5l.5 8.2h4.6l.5-8.2",
  refresh:
    "M8 2.8a5.2 5.2 0 1 1-3.6 8.9 M8 2.8v3.1 M8 2.8L6.2 4.6",
  check: "M3.2 8.2 6.4 11.4 12.8 4.4",
  caution: "M8 2.8 13.2 12.6H2.8z M8 6.4v3.2 M8 11.2h.01",
};

export function ResultsIcon({
  name,
}: {
  name: IconName;
}) {
  return (
    <svg
      className="v3-res-icon"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

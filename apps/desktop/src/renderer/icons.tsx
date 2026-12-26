import type { ReactNode } from "react";

/** Свой набор значков 16×16 одной толщины: эмодзи на разных системах выглядят по-разному. */
const PATHS = {
  plus: <path d="M8 3v10M3 8h10" />,
  up: <path d="M8 13V3.5M3.8 7.6 8 3.4l4.2 4.2" />,
  in: <path d="M8 3v9.5M3.8 8.4 8 12.6l4.2-4.2" />,
  user: (
    <>
      <circle cx="8" cy="5.4" r="2.6" />
      <path d="M2.9 13.4c.5-2.5 2.5-3.9 5.1-3.9s4.6 1.4 5.1 3.9" />
    </>
  ),
  bolt: <path d="M8.9 1.9 3.7 9h3.8l-.8 5.1L12.3 7H8.5z" />,
  gear: (
    <>
      <circle cx="8" cy="8" r="2.1" />
      <path d="M6.9 1.9h2.2l.4 1.7 1.2.7 1.7-.5 1.1 1.9-1.2 1.2v1.4l1.2 1.2-1.1 1.9-1.7-.5-1.2.7-.4 1.7H6.9l-.4-1.7-1.2-.7-1.7.5-1.1-1.9 1.2-1.2V6.9L2.5 5.7l1.1-1.9 1.7.5 1.2-.7z" />
    </>
  ),
  search: (
    <>
      <circle cx="7" cy="7" r="4.2" />
      <path d="m10.2 10.2 3.3 3.3" />
    </>
  ),
  folder: (
    <path d="M2 4.6c0-.6.5-1.1 1.1-1.1h3l1.5 1.7h5.3c.6 0 1.1.5 1.1 1.1v5.1c0 .6-.5 1.1-1.1 1.1H3.1c-.6 0-1.1-.5-1.1-1.1z" />
  ),
  chev: <path d="m6 4 4 4-4 4" />,
  down: <path d="m4 6 4 4 4-4" />,
  check: <path d="m3.2 8.4 3.1 3.1 6.5-7" />,
  term: (
    <>
      <rect x="1.8" y="2.8" width="12.4" height="10.4" rx="2" />
      <path d="m4.6 6 2 2-2 2M8.4 10.2h3" />
    </>
  ),
  diff: <path d="M8 2.8v5M5.5 5.3h5M5.5 12.2h5" />,
  doc: (
    <>
      <path d="M4 1.9h5.2L12.5 5.2v8.9H4z" />
      <path d="M9 2v3.4h3.4" />
    </>
  ),
  sheet: (
    <>
      <rect x="2.3" y="2.6" width="11.4" height="10.8" rx="1.4" />
      <path d="M2.3 6.2h11.4M6.4 6.2v7.2M2.3 9.8h11.4" />
    </>
  ),
  code: <path d="M5.3 4.5 2 8l3.3 3.5M10.7 4.5 14 8l-3.3 3.5" />,
  book: (
    <path d="M8 4.2C6.7 3.2 4.7 2.9 2.2 3v9.3c2.5-.1 4.5.2 5.8 1.2 1.3-1 3.3-1.3 5.8-1.2V3c-2.5-.1-4.5.2-5.8 1.2zM8 4.2v9.3" />
  ),
  branch: (
    <>
      <circle cx="4.5" cy="3.7" r="1.5" />
      <circle cx="4.5" cy="12.3" r="1.5" />
      <circle cx="11.5" cy="5.2" r="1.5" />
      <path d="M4.5 5.2v5.6M11.5 6.7c0 2.3-3.5 1.7-6 3.2" />
    </>
  ),
  undo: <path d="M5.5 3.2 2.6 6.1l2.9 2.9M2.8 6.1h6.4a3.5 3.5 0 0 1 0 7H6.5" />,
  edit: (
    <path d="m3 13 .7-2.9 6.9-6.9a1.3 1.3 0 0 1 1.8 0l.4.4a1.3 1.3 0 0 1 0 1.8l-6.9 6.9zM9.5 4.3l2.2 2.2" />
  ),
  back: <path d="M13 8H3.4M7.4 3.8 3.2 8l4.2 4.2" />,
  reload: <path d="M13 8a5 5 0 1 1-1.6-3.7M13.2 2.4v3.2H10" />,
  x: <path d="m4 4 8 8M12 4l-8 8" />,
  mic: (
    <>
      <rect x="5.9" y="1.8" width="4.2" height="7.8" rx="2.1" />
      <path d="M3.4 7.6a4.6 4.6 0 0 0 9.2 0M8 12.2v2" />
    </>
  ),
  stop: <rect x="4.2" y="4.2" width="7.6" height="7.6" rx="1.4" />,
  eye: (
    <>
      <path d="M1.7 8S4 3.9 8 3.9 14.3 8 14.3 8 12 12.1 8 12.1 1.7 8 1.7 8z" />
      <circle cx="8" cy="8" r="1.9" />
    </>
  ),
  list: <path d="M5.8 4h7.7M5.8 8h7.7M5.8 12h7.7M2.5 4h.6M2.5 8h.6M2.5 12h.6" />,
  panel: (
    <>
      <rect x="1.9" y="2.7" width="12.2" height="10.6" rx="2" />
      <path d="M6.2 2.7v10.6" />
    </>
  ),
  sun: (
    <>
      <circle cx="8" cy="8" r="2.7" />
      <path d="M8 1.7v1.3M8 13v1.3M1.7 8H3M13 8h1.3M3.5 3.5l1 1M11.5 11.5l1 1M12.5 3.5l-1 1M4.5 11.5l-1 1" />
    </>
  ),
  more: (
    <g fill="currentColor" stroke="none">
      <circle cx="3.5" cy="8" r="1.2" />
      <circle cx="8" cy="8" r="1.2" />
      <circle cx="12.5" cy="8" r="1.2" />
    </g>
  ),
  copy: (
    <>
      <rect x="5.3" y="5.3" width="8.2" height="8.2" rx="1.6" />
      <path d="M10.7 5.3V3.9c0-.8-.6-1.4-1.4-1.4H3.9c-.8 0-1.4.6-1.4 1.4v5.4c0 .8.6 1.4 1.4 1.4h1.4" />
    </>
  ),
  ask: (
    <path d="M2.3 4.2c0-.8.6-1.4 1.4-1.4h8.6c.8 0 1.4.6 1.4 1.4v5.6c0 .8-.6 1.4-1.4 1.4H7.2l-3 2.5v-2.5h-.5c-.8 0-1.4-.6-1.4-1.4z" />
  ),
  bulb: <path d="M5.9 10.6a4.1 4.1 0 1 1 4.2 0v1.2H5.9zM6.5 14h3" />,
  expand: <path d="M9.6 2.8h3.6v3.6M13 3 9.3 6.7M6.4 13.2H2.8V9.6M3 13l3.7-3.7" />,
  shrink: <path d="M13 6.7H9.3V3M9.5 6.5l3.7-3.7M3 9.3h3.7V13M6.5 9.5l-3.7 3.7" />,
  globe: (
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M2 8h12M8 2c2 1.9 2.8 3.9 2.8 6S10 12.1 8 14c-2-1.9-2.8-3.9-2.8-6S6 3.9 8 2z" />
    </>
  ),
  clock: (
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.6V8l2.4 1.5" />
    </>
  ),
  warn: (
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 5v3.5M8 11h.01" />
    </>
  ),
  image: (
    <>
      <rect x="2" y="2.8" width="12" height="10.4" rx="1.6" />
      <circle cx="5.7" cy="6.3" r="1.1" />
      <path d="m2.5 11.7 3.4-3.2 2.3 2 2.6-2.7 2.9 2.9" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16, width = 1.4 }: { name: IconName; size?: number; width?: number }) {
  return (
    <svg
      className="icon"
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={width}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {PATHS[name]}
    </svg>
  );
}

/** Дуга «идёт работа». */
export const Spinner = () => (
  <svg className="spinner" aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none">
    <circle className="spinner-track" cx="8" cy="8" r="6" strokeWidth="2" />
    <path d="M8 2a6 6 0 0 1 6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
  </svg>
);

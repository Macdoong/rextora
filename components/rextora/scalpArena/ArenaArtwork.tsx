"use client";

import Image from "next/image";

export type ArenaArtworkName =
  | "brand"
  | "protection"
  | "long"
  | "short"
  | "session"
  | "empty-position";

const ARTWORK: Record<ArenaArtworkName, string> = {
  brand: "/arena-assets/arena-crystal-r.webp",
  protection: "/arena-assets/protection-shield.webp",
  long: "/arena-assets/direction-long.webp",
  short: "/arena-assets/direction-short.webp",
  session: "/arena-assets/session-hourglass.webp",
  "empty-position": "/arena-assets/empty-position-cube.webp",
};

/** Decorative transparent artwork. Meaning is always supplied by adjacent real UI text. */
export function ArenaArtwork({
  name,
  className,
  event,
}: {
  name: ArenaArtworkName;
  className?: string;
  event?: "confirmed";
}) {
  return (
    <span
      className={`arena-art-stage${className ? ` ${className}` : ""}`}
      data-arena-art={name}
      data-event={event}
      aria-hidden="true"
    >
      <Image
        className="arena-art"
        src={ARTWORK[name]}
        alt=""
        width={512}
        height={512}
        unoptimized
        draggable={false}
      />
    </span>
  );
}

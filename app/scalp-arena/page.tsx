import type { Metadata, Viewport } from "next";
import { ArenaV2App } from "@/components/rextora/scalpArenaV2/ArenaV2App";
import "../scalp-arena-v2/arena-v2.css";
import "../scalp-arena-v2/arena-v2-polish.css";
import "./arena-responsive.css";

export const metadata: Metadata = { title: "REXTORA ARENA" };
export const viewport: Viewport = { themeColor: "#080d15", viewportFit: "cover" };

export default function ScalpArenaPage() {
  return <ArenaV2App />;
}

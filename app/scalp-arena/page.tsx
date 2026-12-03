import type { Metadata } from "next";
import { ArenaV2App } from "@/components/rextora/scalpArenaV2/ArenaV2App";
import "../scalp-arena-v2/arena-v2.css";
import "../scalp-arena-v2/arena-v2-polish.css";

export const metadata: Metadata = { title: "REXTORA ARENA" };

export default function ScalpArenaPage() {
  return <ArenaV2App />;
}

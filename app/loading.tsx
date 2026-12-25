"use client";

import Image from "next/image";
import { useAuth } from "@/components/rextora/auth/AuthSessionProvider";

export default function Loading() {
  if (useAuth().user) {
    return <div className="workspace-pending" role="status">화면을 불러오는 중입니다…</div>;
  }
  return (
    <div className="rextora-launch-screen" data-testid="rextora-route-loading-branding">
      <Image
        src="/brand/rextora-v2-horizontal-v5.svg"
        alt="Rextora"
        width={397}
        height={64}
        unoptimized
      />
    </div>
  );
}

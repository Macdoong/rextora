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
        src="/brand/rextora-v2-horizontal.svg"
        alt="Rextora"
        width={460}
        height={128}
        unoptimized
      />
    </div>
  );
}

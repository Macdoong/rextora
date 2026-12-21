"use client";

import { Suspense } from "react";
import { redirect, useSearchParams } from "next/navigation";
import { ExpertStrategiesPage } from "@/components/rextora/strategy/ExpertStrategiesPage";

function StrategiesPageInner() {
  const searchParams = useSearchParams();
  const expert = searchParams.get("expert");
  if (expert === "1") {
    return <ExpertStrategiesPage />;
  }
  redirect("/strategy-search");
}

export default function StrategiesPage() {
  return (
    <Suspense fallback={null}>
      <StrategiesPageInner />
    </Suspense>
  );
}

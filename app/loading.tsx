import Image from "next/image";

export default function Loading() {
  return (
    <div className="rextora-launch-screen" data-testid="rextora-route-loading-branding">
      <Image
        src="/brand/rextora-logo-main-transparent.png"
        alt="Rextora"
        width={460}
        height={128}
        unoptimized
      />
    </div>
  );
}

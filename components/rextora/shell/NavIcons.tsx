import type { SVGProps } from "react";
import {

  Gauge,
  LineChart,
  Menu,


  Settings,
  Shield,
  Target,
  Users, Home, Sparkles, Compass, Gamepad2, FlaskConical, Layers,
} from "lucide-react";

const SIZE = 18;

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function wrap(
  Icon: typeof Gauge,
  { size = SIZE, ...props }: IconProps,
) {
  return (
    <Icon
      size={size}
      strokeWidth={1.75}
      aria-hidden="true"
      {...props}
    />
  );
}

export function NavIcon({
  id,
  className,
  size,
}: {
  id: string;
  className?: string;
  size?: number;
}) {
  const props = { className, size };
  switch (id) {
    case "dashboard":
      return wrap(Home, props);
    case "ai-desk":
      return wrap(Sparkles, props);
    case "strategy-search": // Search workspace
    case "research":
      return wrap(Compass, props);
    case "results":
    case "strategy":
      return wrap(Layers, props);
    case "backtest":
      return wrap(LineChart, props);
    case "paper-trading":
    case "paper":
      return wrap(FlaskConical, props);
    case "scalp-arena":
      return wrap(Gamepad2, props);
    case "live-trading":
    case "live-gate":
    case "approval":
    case "live":
      return wrap(Target, props);
    case "risk":
      return wrap(Shield, props);
    case "settings":
      return wrap(Settings, props);
    case "admin-users":
      return wrap(Users, props);
    case "menu":
    case "full-menu":
      return wrap(Menu, props);
    default:
      return wrap(Gauge, props);
  }
}

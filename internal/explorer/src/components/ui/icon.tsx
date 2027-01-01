import {
  Activity,
  ArrowLeft,
  BookOpen,
  Bot,
  ChartColumn,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Copy,
  Crosshair,
  FileText,
  Gauge,
  History,
  Layers,
  Maximize2,
  Minimize2,
  Network,
  RefreshCw,
  Search,
  ShieldBan,
  Sparkles,
  TriangleAlert,
  Wrench,
  X,
  type LucideIcon,
} from 'lucide-react';

// Semantic names map to Lucide icons. Add a name here instead of drawing an SVG.
const iconComponents = {
  graph: Network,
  usage: ChartColumn,
  sessions: History,
  diagnostics: Activity,
  ok: CircleCheck,
  file: FileText,
  gauge: Gauge,
  refresh: RefreshCw,
  search: Search,
  expand: Maximize2,
  collapse: Minimize2,
  close: X,
  tool: Wrench,
  agent: Bot,
  skill: Sparkles,
  rule: BookOpen,
  hook: ShieldBan,
  alert: TriangleAlert,
  compact: Layers,
  copy: Copy,
  focus: Crosshair,
  back: ArrowLeft,
  chevronDown: ChevronDown,
  chevronRight: ChevronRight,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof iconComponents;

export function Icon({
  name,
  className,
}: {
  name: IconName;
  className?: string;
}) {
  const Component = iconComponents[name];

  return <Component aria-hidden="true" className={className} />;
}

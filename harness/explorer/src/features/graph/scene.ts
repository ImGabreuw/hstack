import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3-force';
import { select } from 'd3-selection';
import { zoom, zoomIdentity, type ZoomTransform } from 'd3-zoom';
import { neighbourhood } from '../../lib/graph-model.ts';
import type { Settings } from './settings.ts';

export type SceneNode = {
  id: string;
  label: string;
  color: string;
  radius: number;
  /** Drawn as an outline: referenced, but with no file behind it. */
  hollow: boolean;
};

export type SceneLink = { source: string; target: string };

type Body = SceneNode & SimulationNodeDatum & { alpha: number };
type Spring = SimulationLinkDatum<Body>;

type Handlers = {
  onSelect: (id: string | null) => void;
  onFocus: (id: string) => void;
};

const accent = '#3b82f6';
const clamp = (value: number) => Math.max(0, Math.min(1, value));

/**
 * The Obsidian-like canvas: a live force simulation with pan, zoom, node
 * dragging and neighbourhood highlighting. It owns no React state.
 */
export function createScene(canvas: HTMLCanvasElement, handlers: Handlers) {
  const context = canvas.getContext('2d')!;
  const simulation = forceSimulation<Body>().stop();
  const bodies = new Map<string, Body>();
  let springs: Spring[] = [];
  let links: SceneLink[] = [];
  let settings: Settings | null = null;
  let transform: ZoomTransform = zoomIdentity;
  let selected: string | null = null;
  let hovered: string | null = null;
  let near: Set<string> | null = null;
  let dragged: Body | null = null;
  let pressed: { x: number; y: number } | null = null;
  let fitKey: string | null = null;
  let signature = '';
  let dirty = true;

  const size = () => canvas.getBoundingClientRect();

  function pointer(event: { clientX: number; clientY: number }) {
    const box = size();
    return [event.clientX - box.left, event.clientY - box.top] as const;
  }

  function hit(event: { clientX: number; clientY: number }): Body | null {
    const [x, y] = transform.invert(pointer(event) as [number, number]);
    let best: Body | null = null;
    let distance = Infinity;
    for (const body of bodies.values()) {
      const d = Math.hypot(body.x! - x, body.y! - y);
      // Small dots stay easy to grab: at least 8 screen pixels.
      if (d <= Math.max(body.radius, 8 / transform.k) && d < distance) {
        best = body;
        distance = d;
      }
    }

    return best;
  }

  function highlight() {
    const id = hovered ?? selected;
    near = id && bodies.has(id) ? neighbourhood(links, id) : null;
    dirty = true;
  }

  const zoomer = zoom<HTMLCanvasElement, unknown>()
    .scaleExtent([0.08, 6])
    .filter((event: MouseEvent | TouchEvent | WheelEvent) => {
      if (event.type === 'wheel') return true;

      const point = 'touches' in event ? event.touches[0] : event;
      return !!point && !hit(point) && !('button' in event && event.button);
    })
    .on('zoom', (event: { transform: ZoomTransform }) => {
      transform = event.transform;
      dirty = true;
    });
  select(canvas).call(zoomer).on('dblclick.zoom', null);

  function fit() {
    const { width, height } = size();
    if (!bodies.size || !width || !height) return;

    const all = [...bodies.values()];
    const xs = all.map((b) => b.x!);
    const ys = all.map((b) => b.y!);
    const [left, right] = [Math.min(...xs), Math.max(...xs)];
    const [top, bottom] = [Math.min(...ys), Math.max(...ys)];
    const k = Math.min(
      1.6,
      width / (right - left + 120),
      height / (bottom - top + 120),
    );
    zoomer.transform(
      select(canvas),
      zoomIdentity
        .translate(width / 2, height / 2)
        .scale(k)
        .translate(-(left + right) / 2, -(top + bottom) / 2),
    );
  }

  function applyForces() {
    if (!settings) return;

    const { center, repel, linkForce, linkDistance } = settings;
    simulation
      .force('charge', forceManyBody<Body>().strength(-repel).distanceMax(600))
      .force('x', forceX<Body>(0).strength(center))
      .force('y', forceY<Body>(0).strength(center))
      .force(
        'collide',
        forceCollide<Body>((body) => body.radius + 3),
      )
      .force(
        'link',
        forceLink<Body, Spring>(springs)
          .id((body) => body.id)
          .distance(linkDistance)
          .strength(linkForce),
      );
  }

  function drawLink({ source, target }: Spring, color: string) {
    const from = source as Body;
    const to = target as Body;
    const active =
      near !== null && [from.id, to.id].includes(hovered ?? selected ?? '');
    context.globalAlpha = active ? 0.9 : near ? 0.05 : 0.18;
    context.strokeStyle = context.fillStyle = active ? accent : color;
    context.lineWidth =
      (settings!.linkWidth * (active ? 1.6 : 1)) / Math.sqrt(transform.k);
    context.beginPath();
    context.moveTo(from.x!, from.y!);
    context.lineTo(to.x!, to.y!);
    context.stroke();
    if (!settings!.arrows) return;

    const angle = Math.atan2(to.y! - from.y!, to.x! - from.x!);
    const length = 6 + settings!.linkWidth;
    const x = to.x! - Math.cos(angle) * to.radius;
    const y = to.y! - Math.sin(angle) * to.radius;
    context.beginPath();
    context.moveTo(x, y);
    for (const side of [-0.45, 0.45])
      context.lineTo(
        x - Math.cos(angle + side) * length,
        y - Math.sin(angle + side) * length,
      );
    context.fill();
  }

  function draw() {
    const { width, height } = size();
    const ratio = window.devicePixelRatio || 1;
    const color = getComputedStyle(canvas).color;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.translate(transform.x, transform.y);
    context.scale(transform.k, transform.k);

    for (const spring of springs) drawLink(spring, color);

    for (const body of bodies.values()) {
      context.globalAlpha = body.alpha;
      context.beginPath();
      context.arc(body.x!, body.y!, body.radius, 0, Math.PI * 2);
      if (body.hollow) {
        context.strokeStyle = body.color;
        context.lineWidth = 1.5;
        context.stroke();
      } else {
        context.fillStyle = body.color;
        context.fill();
      }
      if (body.id !== (hovered ?? selected)) continue;

      context.strokeStyle = accent;
      context.lineWidth = 2 / transform.k;
      context.beginPath();
      context.arc(body.x!, body.y!, body.radius + 3, 0, Math.PI * 2);
      context.stroke();
    }

    context.fillStyle = color;
    context.textAlign = 'center';
    context.textBaseline = 'top';
    context.font = `${11 / transform.k}px Inter, sans-serif`;
    for (const body of bodies.values()) {
      // Labels fade in with zoom, and hubs show theirs first.
      const zoomed = clamp(
        (transform.k * (1 + body.radius / 12) - settings!.textFade) / 0.4,
      );
      const opacity = near?.has(body.id)
        ? body.alpha
        : near
          ? zoomed * 0.1
          : zoomed;
      if (opacity < 0.02) continue;

      context.globalAlpha = opacity;
      context.fillText(body.label, body.x!, body.y! + body.radius + 3);
    }
    context.globalAlpha = 1;
  }

  let frame = requestAnimationFrame(function loop() {
    frame = requestAnimationFrame(loop);
    if (!settings) return;

    if (simulation.alpha() > simulation.alphaMin()) {
      simulation.tick();
      dirty = true;
    }
    for (const body of bodies.values()) {
      const target = !near || near.has(body.id) ? 1 : 0.12;
      if (Math.abs(target - body.alpha) < 0.01) continue;

      body.alpha += (target - body.alpha) * 0.22;
      dirty = true;
    }
    if (!dirty) return;

    dirty = false;
    draw();
  });

  const resizer = new ResizeObserver(() => {
    const { width, height } = size();
    const ratio = window.devicePixelRatio || 1;
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    dirty = true;
  });
  resizer.observe(canvas);

  function release() {
    if (!dragged) return;

    dragged.fx = dragged.fy = null;
    dragged = null;
    simulation.alphaTarget(0);
  }

  function onPointerDown(event: PointerEvent) {
    if (event.button) return;

    pressed = { x: event.clientX, y: event.clientY };
    dragged = hit(event);
    if (dragged) canvas.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event: PointerEvent) {
    if (dragged) {
      // A click must not shake the graph; only a real drag reheats it.
      if (
        pressed &&
        Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < 4
      )
        return;

      pressed = null;
      const [x, y] = transform.invert(pointer(event) as [number, number]);
      dragged.fx = x;
      dragged.fy = y;
      simulation.alphaTarget(0.3);
      if (simulation.alpha() < 0.1) simulation.alpha(0.1);
      return;
    }
    const id = hit(event)?.id ?? null;
    canvas.style.cursor = id ? 'pointer' : 'grab';
    if (id === hovered) return;

    hovered = id;
    highlight();
  }

  function onPointerUp(event: PointerEvent) {
    const clicked =
      pressed &&
      Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < 4;
    if (clicked) handlers.onSelect(dragged?.id ?? null);
    pressed = null;
    release();
  }

  function onPointerLeave() {
    if (dragged) return;

    hovered = null;
    highlight();
  }

  function onDoubleClick(event: MouseEvent) {
    const body = hit(event);
    if (body) handlers.onFocus(body.id);
  }

  const listeners = {
    pointerdown: onPointerDown,
    pointermove: onPointerMove,
    pointerup: onPointerUp,
    pointercancel: release,
    pointerleave: onPointerLeave,
    dblclick: onDoubleClick,
  } as unknown as Record<string, EventListener>;
  for (const [name, listener] of Object.entries(listeners))
    canvas.addEventListener(name, listener);

  return {
    /** `nextFitKey` changes when the camera should frame the graph again. */
    update(
      nodes: readonly SceneNode[],
      nextLinks: readonly SceneLink[],
      nextSettings: Settings,
      nextFitKey: string,
    ) {
      const next = JSON.stringify([
        nodes.map((node) => [node.id, node.radius]),
        nextLinks,
        nextSettings.center,
        nextSettings.repel,
        nextSettings.linkForce,
        nextSettings.linkDistance,
      ]);
      const moved = next !== signature;
      signature = next;
      settings = nextSettings;

      // Existing bodies keep their position and velocity across updates.
      const ids = new Set(nodes.map((node) => node.id));
      for (const id of bodies.keys()) if (!ids.has(id)) bodies.delete(id);
      for (const node of nodes) {
        const body = bodies.get(node.id);
        if (body) Object.assign(body, node);
        else bodies.set(node.id, { ...node, alpha: 1 });
      }

      if (moved) {
        links = [...nextLinks];
        springs = links.map((link) => ({ ...link }));
        simulation.nodes([...bodies.values()]);
        applyForces();
        simulation.alpha(Math.max(simulation.alpha(), 0.5));
      }
      if (nextFitKey !== fitKey) {
        fitKey = nextFitKey;
        // Settle most of the layout before the first paint, then keep easing.
        simulation.alpha(1).tick(160);
        fit();
      }
      highlight();
    },
    select(id: string | null) {
      selected = id;
      highlight();
    },
    fit,
    destroy() {
      cancelAnimationFrame(frame);
      resizer.disconnect();
      select(canvas).on('.zoom', null);
      for (const [name, listener] of Object.entries(listeners))
        canvas.removeEventListener(name, listener);
    },
  };
}

export type Scene = ReturnType<typeof createScene>;

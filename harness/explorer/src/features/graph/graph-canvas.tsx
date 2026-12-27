import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui/button.tsx';
import {
  createScene,
  type Scene,
  type SceneLink,
  type SceneNode,
} from './scene.ts';
import type { Settings } from './settings.ts';

export function GraphCanvas({
  nodes,
  links,
  settings,
  fitKey,
  selected,
  onSelect,
  onFocus,
}: {
  nodes: readonly SceneNode[];
  links: readonly SceneLink[];
  settings: Settings;
  fitKey: string;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onFocus: (id: string) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [scene, setScene] = useState<Scene | null>(null);
  const handlers = useRef({ onSelect, onFocus });
  useEffect(() => {
    handlers.current = { onSelect, onFocus };
  });

  useEffect(() => {
    const created = createScene(canvas.current!, {
      onSelect: (id) => handlers.current.onSelect(id),
      onFocus: (id) => handlers.current.onFocus(id),
    });
    setScene(created);

    return () => created.destroy();
  }, []);

  useEffect(() => {
    scene?.update(nodes, links, settings, fitKey);
  }, [scene, nodes, links, settings, fitKey]);

  useEffect(() => scene?.select(selected), [scene, selected]);

  return (
    <>
      <canvas
        aria-label="Graph canvas. Use the file search to select nodes by keyboard."
        className="absolute inset-0 size-full touch-none text-foreground"
        ref={canvas}
        role="img"
      />
      <Button
        className="absolute bottom-3 left-3"
        onClick={() => scene?.fit()}
        size="sm"
        type="button"
        variant="outline"
      >
        Fit to screen
      </Button>
    </>
  );
}

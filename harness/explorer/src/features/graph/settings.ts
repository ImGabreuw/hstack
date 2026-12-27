export const sizeMetrics = {
  links: 'Links',
  tokens: 'Estimated tokens',
  observations: 'Observations (30 days)',
} as const;

export type SizeMetric = keyof typeof sizeMetrics;

export const sliders = {
  textFade: { label: 'Text fade threshold', min: 0.2, max: 3, step: 0.1 },
  nodeSize: { label: 'Node size', min: 0.4, max: 2.5, step: 0.1 },
  linkWidth: { label: 'Link thickness', min: 0.4, max: 4, step: 0.2 },
  center: { label: 'Center force', min: 0, max: 0.3, step: 0.01 },
  repel: { label: 'Repel force', min: 20, max: 600, step: 10 },
  linkForce: { label: 'Link force', min: 0, max: 1, step: 0.05 },
  linkDistance: { label: 'Link distance', min: 20, max: 250, step: 5 },
} as const;

export type SliderId = keyof typeof sliders;

export type Settings = Record<SliderId, number> & {
  arrows: boolean;
  sizeBy: SizeMetric;
};

export const defaultSettings: Settings = {
  textFade: 0.9,
  nodeSize: 1,
  linkWidth: 1,
  center: 0.05,
  repel: 320,
  linkForce: 0.5,
  linkDistance: 110,
  arrows: false,
  sizeBy: 'links',
};

// How each layer is drawn. Display only: nothing here affects a check.
// One place on purpose: a site-wide setting replaces entries (see cleanStyles), and an imported style file
// (QGIS .qml, Esri .lyrx) can later do the same. The fields follow the simple line and fill symbols those
// formats share:
//   color        outline colour as #rrggbb, also used for the fill pattern
//   weight       outline width in pixels
//   line         outline: 'solid' | 'dashed' | 'dotted' | 'dashdot'
//   pattern      fill: 'solid' | 'none' | 'diagonal' | 'backdiagonal' | 'cross' | 'horizontal' | 'vertical' | 'dots'
//   fillOpacity  opacity of a solid fill
// Red, amber and green are kept for job status, so no default uses them as a layer's main colour.
export const LINES = ['solid', 'dashed', 'dotted', 'dashdot'];
export const PATTERNS = ['solid', 'none', 'diagonal', 'backdiagonal', 'cross', 'horizontal', 'vertical', 'dots'];
export const STYLES_STORAGE_KEY = 'styles-site';

export const LAYER_STYLES = {
  // Heritage: one colour for both. Cultural heritage is a light tint; Historic heritage is hatched.
  'act-heritage-consult': { color: '#7e22ce', weight: 1.5, line: 'solid', pattern: 'solid', fillOpacity: 0.08 },
  'ex-assets': { color: '#1d4ed8', weight: 2.5, line: 'solid', pattern: 'none' },
  'ex-burnt-area': { color: '#44403c', weight: 1.5, line: 'dashdot', pattern: 'solid', fillOpacity: 0.1 },
  'ex-hotspot-cordon': { color: '#c026d3', weight: 2.5, line: 'solid', pattern: 'cross' },
  'ex-hazard-trees': { color: '#7c2d12', weight: 2, line: 'solid', pattern: 'vertical' },
  'ex-unstable-slopes': { color: '#0e7490', weight: 2, line: 'solid', pattern: 'horizontal' },
  'ex-uxo': { color: '#1f2937', weight: 2, line: 'solid', pattern: 'cross' },
  'ex-regrowth-plots': { color: '#4d7c0f', weight: 2, line: 'dotted', pattern: 'backdiagonal' },
  'act-heritage': { color: '#7e22ce', weight: 1.5, line: 'solid', pattern: 'diagonal' },
  'act-access': { color: '#334155', weight: 2, line: 'dashed', pattern: 'none' },
};

const FALLBACK = { color: '#555555', weight: 2, line: 'solid', pattern: 'solid', fillOpacity: 0.15 };

/** The layer with its full default drawing style: fallback, then the layer's own style, then the table above. */
export const withStyle = (layer) => ({ ...layer, style: { ...FALLBACK, ...layer.style, ...LAYER_STYLES[layer.id] } });

/**
 * Check site style settings from an untrusted caller: { layerId: { color, weight, line, pattern } }.
 * Returns only known layers and known fields. Throws an Error with a message fit to show the user.
 */
export function cleanStyles(input, layerIds) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('The style settings are not in the expected form.');
  const known = new Set(layerIds);
  const out = {};
  for (const [id, style] of Object.entries(input)) {
    if (!known.has(id) || !style || typeof style !== 'object') continue;
    const { color, weight, line, pattern } = style;
    if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) throw new Error(`The colour for ${id} must be in the form #rrggbb.`);
    if (typeof weight !== 'number' || !(weight >= 0.5 && weight <= 6)) throw new Error(`The line width for ${id} must be from 0.5 to 6.`);
    if (!LINES.includes(line)) throw new Error(`The line style for ${id} is not one of: ${LINES.join(', ')}.`);
    if (!PATTERNS.includes(pattern)) throw new Error(`The fill for ${id} is not one of: ${PATTERNS.join(', ')}.`);
    out[id] = { color: color.toLowerCase(), weight: Math.round(weight * 2) / 2, line, pattern };
  }
  return out;
}

/** Layers with site settings laid over their default styles. */
export const applyStyles = (layers, overrides) =>
  layers.map((layer) => (overrides?.[layer.id] ? { ...layer, style: { ...layer.style, ...overrides[layer.id] } } : layer));

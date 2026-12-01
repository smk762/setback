// SYNTHETIC sample constraint layers near Wellington, NZ — for the spike and the demo scaffold only.
// Shapes are hand-drawn approximations, not authoritative data. Real demo layers come from
// argus-atlas osm + licensed NZ open data (see DATA.md once added).
export const sampleLayers = [
  {
    id: 'waterways',
    name: 'Waterway setbacks',
    rule: 'warn',
    bufferM: 20,
    style: { color: '#1d6fd1' },
    features: [
      {
        type: 'Feature',
        properties: { name: 'Sample stream (synthetic)' },
        geometry: {
          type: 'LineString',
          coordinates: [
            [174.7525, -41.2905], [174.7562, -41.2861], [174.7601, -41.2822],
            [174.7655, -41.2779], [174.7712, -41.2731], [174.7768, -41.2683], [174.7849, -41.2622],
          ],
        },
      },
    ],
  },
  {
    id: 'heritage',
    name: 'Heritage sites',
    rule: 'block',
    bufferM: 10,
    style: { color: '#b3261e' },
    features: [
      {
        type: 'Feature',
        properties: { name: 'Sample heritage site (synthetic)' },
        geometry: {
          type: 'Polygon',
          coordinates: [[
            [174.7738, -41.2803], [174.7771, -41.2789], [174.7786, -41.2812],
            [174.7752, -41.2827], [174.7738, -41.2803],
          ]],
        },
      },
    ],
  },
  {
    id: 'habitat',
    name: 'Protected habitat',
    rule: 'warn',
    bufferM: 0,
    style: { color: '#2e7d32' },
    features: [
      {
        type: 'Feature',
        properties: { name: 'Sample bush reserve (synthetic)' },
        geometry: {
          type: 'Polygon',
          coordinates: [[
            [174.7572, -41.2789], [174.7651, -41.2742], [174.7693, -41.2788],
            [174.7629, -41.2846], [174.7572, -41.2789],
          ]],
        },
      },
    ],
  },
];

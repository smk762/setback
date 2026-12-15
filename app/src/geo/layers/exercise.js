// Synthetic layers for the scenario exercise: recovery works after a FICTIONAL bushfire on the Mount Ainslie –
// Mount Majura ridge. Nothing here records a real event. Names read as they would on an operations map (user,
// 12 Dec 2026); every layer still carries exercise: true and the source and credit below, which say it is synthetic.
// Shapes are authored in MGA2020 zone 55 eastings and northings and stored as GDA2020 longitude/latitude.
import * as turf from '@turf/turf';
import { measureCrs } from '../crs.js';

const MGA55 = measureCrs(55);
const round = (n) => Math.round(n * 1e6) / 1e6;
const ll = ([e, n]) => MGA55.inverse([e, n]).map(round);
const polygon = (grid, name) => turf.polygon([[...grid, grid[0]].map(ll)], { name });
const circle = ([e, n], radiusM, name, steps = 32) =>
  polygon(Array.from({ length: steps }, (_, i) => [e + radiusM * Math.cos((2 * Math.PI * i) / steps), n + radiusM * Math.sin((2 * Math.PI * i) / steps)]), name);
const square = ([e, n], sideM, name) => polygon([[e, n], [e + sideM, n], [e + sideM, n + sideM], [e, n + sideM]], name);
/** A corridor of the given half-width either side of a grid polyline (square ends, mitre-free: one quad per leg). */
const corridor = (line, halfM, name) =>
  turf.multiPolygon(
    line.slice(1).map((b, i) => {
      const a = line[i];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const ox = (-(b[1] - a[1]) / len) * halfM;
      const oy = ((b[0] - a[0]) / len) * halfM;
      const quad = [[a[0] + ox, a[1] + oy], [b[0] + ox, b[1] + oy], [b[0] - ox, b[1] - oy], [a[0] - ox, a[1] - oy]];
      return [[...quad, quad[0]].map(ll)];
    }),
    { name },
  );

const layer = (id, name, rule, bufferM, color, features, extra = {}) => ({
  id,
  name,
  group: 'Access restrictions', // the legend section; layers that are not an access restriction say otherwise
  rule,
  bufferM,
  accuracyM: 5,
  crs: 'EPSG:7844',
  source: 'Synthetic, made for the scenario exercise',
  attribution: 'Exercise data: not a real event',
  exercise: true,
  style: { color },
  features,
  ...extra,
});

export const exerciseLayers = [
  layer(
    'ex-burnt-area',
    'Burnt area',
    'info',
    0,
    '#5e4b3c',
    [
      polygon(
        [
          [696450, 6096300], [697100, 6097000], [697500, 6097900], [698050, 6098700], [698900, 6098900],
          [699500, 6098300], [699600, 6097300], [699200, 6096300], [698700, 6095500], [698000, 6094900],
          [697200, 6094800], [696600, 6095300],
        ],
        'Burnt area',
      ),
    ],
    { context: true, group: 'Layers', shown: false },
  ),
  layer('ex-hotspot-cordon', 'Hotspot cordon', 'block', 30, '#d1242f', [
    circle([698150, 6097250], 120, 'Hotspot cordon 1'),
    circle([698950, 6096400], 90, 'Hotspot cordon 2'),
  ]),
  layer('ex-hazard-trees', 'Tree fall hazard', 'block', 0, '#9a3412', [
    corridor([[696900, 6096250], [697250, 6096700], [697450, 6097250]], 40, 'Fire-damaged trees: western track'),
    corridor([[698300, 6095300], [698800, 6095800], [699050, 6096150]], 40, 'Fire-damaged trees: summit road'),
    corridor([[697800, 6098150], [698300, 6098500]], 40, 'Fire-damaged trees: northern saddle'),
  ], {
    // A planner may clear a block from this layer on evidence from the field: the zone is blocked only until
    // its trees are assessed. Cordons, heritage and consult areas are not like that and cannot be cleared.
    clearable: true,
    clearKind: 'assessment', // only a photo of this kind is evidence (#42)
    clearBy: 'An assessment of the fire-damaged trees in the zone, with a field photo as evidence.',
  }),
  layer('ex-unstable-slopes', 'Unstable ground', 'warn', 20, '#b26a00', [
    polygon([[697700, 6097500], [698050, 6097800], [698300, 6098250], [698000, 6098350], [697600, 6097950]], 'Burnt slope: west face'),
    polygon([[698500, 6095700], [698900, 6095650], [699000, 6095950], [698650, 6096050]], 'Karst subsidence: southern gully'),
  ]),
  layer('ex-uxo', 'Unexploded ordnance', 'block', 50, '#1f2937', [
    polygon([[699900, 6097300], [700500, 6097350], [700450, 6097900], [699950, 6097850]], 'UXO area: eastern footslope'),
  ]),
  layer('ex-regrowth-plots', 'Regrowth monitoring', 'warn', 10, '#216e4e', [
    square([697350, 6096000], 50, 'Regrowth plot A'),
    square([698450, 6097600], 50, 'Regrowth plot B'),
    square([699150, 6097000], 50, 'Regrowth plot C'),
  ], { group: 'Layers', shown: false }),
];

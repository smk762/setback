// Synthetic assets for the scenario exercise: the tracks, fences, lines and structures a risk register refers
// to. Fictional names on real terrain; nothing here records a real asset. Authored in MGA2020 zone 55 eastings
// and northings, stored as GDA2020 longitude/latitude.
import * as turf from '@turf/turf';
import { measureCrs } from '../crs.js';

const MGA55 = measureCrs(55);
const round = (n) => Math.round(n * 1e6) / 1e6;
const ll = ([e, n]) => MGA55.inverse([e, n]).map(round);
const line = (id, name, grid, props = {}) => turf.lineString(grid.map(ll), { id, name, kind: 'line', ...props });
const point = (id, name, grid, props = {}) => turf.point(ll(grid), { id, name, kind: 'point', ...props });
const area = (id, name, grid, props = {}) => turf.polygon([[...grid, grid[0]].map(ll)], { id, name, kind: 'area', ...props });
const squares = (id, name, corners, side, props = {}) =>
  turf.multiPolygon(corners.map(([e, n]) => [[[e, n], [e + side, n], [e + side, n + side], [e, n + side], [e, n]].map(ll)]), { id, name, kind: 'area', ...props });

/**
 * The lines and areas a register row can be placed on: tracks, fences, containment lines, sites. The import gives a
 * matched job this shape, and the job's own outline then draws it, so these are not drawn as a layer.
 */
const shapes = [
  line('saddle-fire-trail', 'Saddle Fire Trail', [[696700, 6095400], [697300, 6096100], [697700, 6096900], [698100, 6097700], [698400, 6098200]], { type: 'fire trail' }),
  line('western-walking-track', 'Western Walking Track', [[696500, 6096300], [696900, 6096250], [697250, 6096700], [697450, 6097250], [697800, 6097600]], { type: 'walking track' }),
  line('summit-road', 'Summit Road', [[698000, 6094900], [698300, 6095300], [698800, 6095800], [699050, 6096150], [698900, 6096700]], { type: 'sealed road' }),
  area('summit-lookout', 'Summit Lookout and Car Park', [[698850, 6096700], [698930, 6096700], [698930, 6096780], [698850, 6096780]], { type: 'visitor site' }),
  line('western-boundary-fence', 'Western Boundary Fence', [[696450, 6096300], [697100, 6097000], [697500, 6097900], [698050, 6098700]], { type: 'fence' }),
  line('eastern-boundary-fence', 'Eastern Boundary Fence', [[699500, 6098300], [699600, 6097300], [699200, 6096300], [698700, 6095500]], { type: 'fence' }),
  line('internal-stock-fence', 'Internal Stock Fence', [[697600, 6095600], [698300, 6096300], [698900, 6097200]], { type: 'fence' }),
  line('northern-containment-line', 'Northern Containment Line', [[697500, 6097900], [697900, 6098150], [698300, 6098500], [698900, 6098900]], { type: 'containment line', method: 'dozer', provenance: 'unverified' }),
  line('southern-containment-line', 'Southern Containment Line', [[696600, 6095300], [697200, 6094800], [698000, 6094900]], { type: 'containment line', method: 'hand line', provenance: 'verified' }),
  line('powerline-easement-track', 'Powerline Easement Track', [[699300, 6095200], [699350, 6096200], [699450, 6097400], [699500, 6098300]], { type: 'easement' }),
  line('reservoir-access-road', 'Reservoir Access Road', [[696600, 6095300], [696900, 6095800], [697350, 6096000]], { type: 'unsealed road' }),
  line('urban-interface-fuel-break', 'Urban Interface Fuel Break', [[696450, 6096300], [696500, 6095800], [696600, 6095300]], { type: 'fuel break' }),
  area('quarry-dam', 'Quarry Dam', [[698600, 6097900], [698720, 6097900], [698740, 6098000], [698620, 6098030]], { type: 'dam' }),
  squares('regrowth-monitoring-plots', 'Regrowth Monitoring Plots', [[697350, 6096000], [698450, 6097600], [699150, 6097000]], 50, { type: 'monitoring plot' }),
];

/** Point assets drawn on the map: gates, signs, bridges, toilets, water points, crossings. */
const points = [
  point('gully-creek-crossing', 'Gully Creek Crossing', [697950, 6096500], { type: 'culvert' }),
  point('ridge-water-tank', 'Ridge Water Tank', [698200, 6097900], { type: 'water point' }),
  point('trailhead-signs', 'Trailhead Signs', [696500, 6096300], { type: 'signage' }),
  point('saddle-trail-gate', 'Saddle Fire Trail gate', [696700, 6095400], { type: 'gate' }),
  point('summit-road-gate', 'Summit Road gate', [698000, 6094900], { type: 'gate' }),
  point('easement-gate', 'Powerline Easement gate', [699300, 6095200], { type: 'gate' }),
  point('western-track-footbridge', 'Western Walking Track footbridge', [697075, 6096475], { type: 'bridge' }),
  point('summit-toilets', 'Summit toilets', [698910, 6096760], { type: 'toilets' }),
  point('lookout-sign', 'Summit lookout sign', [698860, 6096710], { type: 'signage' }),
];

export const exerciseAssets = {
  id: 'ex-assets',
  name: 'Assets',
  group: 'Layers',
  rule: 'info',
  context: true, // drawn for reference and matched by the register import; not a constraint
  bufferM: 0,
  accuracyM: 5,
  crs: 'EPSG:7844',
  source: 'Synthetic, made for the scenario exercise',
  attribution: 'Exercise data: not a real event',
  exercise: true,
  style: { color: '#1d4ed8' },
  features: points,
};

/** Everything a register row can be matched to and placed on: the shapes above and the point assets. */
export const registerAssets = [...shapes, ...points];

/** Assets in the shape the register import matches against: [{ id, name }]. */
export const assetIndex = registerAssets.map((f) => ({ id: f.properties.id, name: f.properties.name }));

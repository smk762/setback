// Constraint layers for the demo: ACT Government open data for the working area, plus the synthetic exercise
// layers.
//   context     drawn on the map but not checked
//   group       the legend section: 'Access restrictions' or 'Layers' (data an administrator loads has its own)
//   shown       false for a layer that starts off on the map
//   consult     checked, but the finding is yes/no advice with no feature name or measurement
//   restricted  checked on the server only: never sent to a browser (none in the demo; for agency-held site data)
import heritage from './act-heritage.js';
import heritageConsult from './act-heritage-consult.js';
import access from './act-access-restrictions.js';
import { exerciseLayers } from './exercise.js';
import { exerciseAssets } from './exercise-assets.js';
import { withStyle } from './styles.js';

/** Working area, [W, S, E, N] in GDA2020 longitude/latitude: Mount Ainslie and Mount Majura, ACT. */
export const WORKING_AREA = [149.12, -35.31, 149.23, -35.2];

// In legend order: the access restrictions, then the other layers. Heritage is two layers: Historic heritage (the
// register's historic places) and Cultural heritage (its Aboriginal places, generalised to one consult area).
const background = (layer) => layer.group === 'Layers';
export const demoLayers = [
  ...exerciseLayers.filter((l) => !background(l)), access,
  heritage, heritageConsult, exerciseAssets, ...exerciseLayers.filter(background),
].map(withStyle);
export const checkedLayers = demoLayers.filter((layer) => !layer.context);
/** What a browser may be given: everything except restricted layers. */
export const publicLayers = demoLayers.filter((layer) => !layer.restricted);

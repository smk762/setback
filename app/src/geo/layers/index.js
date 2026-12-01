// Constraint layers for the demo: ACT Government open data for the working area, plus the synthetic exercise
// layers. Layers marked `context` are drawn on the map but not checked.
import heritage from './act-heritage.js';
import access from './act-access-restrictions.js';
import bushfireProne from './act-bushfire-prone.js';
import { exerciseLayers } from './exercise.js';

/** Working area, [W, S, E, N] in GDA2020 longitude/latitude: Mount Ainslie and Mount Majura, ACT. */
export const WORKING_AREA = [149.12, -35.31, 149.23, -35.2];

export const demoLayers = [bushfireProne, ...exerciseLayers, heritage, access];
export const checkedLayers = demoLayers.filter((layer) => !layer.context);

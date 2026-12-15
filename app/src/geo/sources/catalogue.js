// Public datasets an administrator can add for the area on their map. Each entry was checked before it was
// listed: the service is public, its licence allows this use, and the credit is in the form the publisher asks
// for. DATA.md has a row for each. Add a row there before adding an entry here.
//   rule, bufferM, context   how the layer is checked once added (an administrator can remove the layer, not change these)
//   props(attributes)        the few attributes kept on each feature; `name` is what findings cite
const ACTMAPI = 'https://services1.arcgis.com/E5n4f1VY84i0xSjy/arcgis/rest/services';
const ACT_TERMS = 'https://www.actmapi.act.gov.au/terms-and-conditions';
const act = (dataset) => ({
  base: ACTMAPI,
  zone: 55, // native grid: GDA2020 / MGA zone 55
  licence: 'CC BY 4.0',
  terms: ACT_TERMS,
  source: `${dataset}, ACTmapi`,
  attribution: `${dataset} from ACTmapi ©Australian Capital Territory`,
});
const text = (v) => (v == null || v === '' ? null : String(v));

export const CATALOGUE = [
  {
    id: 'act-registered-trees',
    name: 'Registered trees',
    about: 'Trees on the ACT Tree Register, protected under the Urban Forest Act. Jobs within 15 m get a warning.',
    ...act('ACTGOV Tree Register'),
    service: 'ACTGOV_Tree_Register_public_view/FeatureServer/1',
    fields: ['TREE_REFERENCE_NUMBER', 'COMMON_NAME', 'BOTANICAL_NAME', 'STATUS', 'LOCATION'],
    props: (a) => ({ name: `${a.COMMON_NAME ?? a.BOTANICAL_NAME ?? 'Registered tree'} (${a.TREE_REFERENCE_NUMBER ?? 'no reference'})`, status: text(a.STATUS), location: text(a.LOCATION) }),
    layer: { rule: 'warn', bufferM: 15, accuracyM: 5 },
    style: { color: '#15803d', weight: 2, line: 'solid', pattern: 'dots' },
  },
  {
    id: 'act-threatened-woodland',
    name: 'Potential threatened woodland',
    about: 'Potential distribution of woodland communities listed as threatened in the ACT or nationally. Jobs that touch a patch get a warning.',
    ...act('ACTGOV Potential Threatened Woodland'),
    service: 'ACTGOV_Woodland_Threatened/FeatureServer/0',
    fields: ['vegCommunity', 'actConservationStatus', 'nationalConservationStatus', 'patchQuality', 'location'],
    props: (a) => ({ name: text(a.vegCommunity) ?? 'Threatened woodland patch', actStatus: text(a.actConservationStatus), nationalStatus: text(a.nationalConservationStatus), quality: text(a.patchQuality), location: text(a.location) }),
    layer: { rule: 'warn', bufferM: 0, accuracyM: 10 },
    style: { color: '#3f6212', weight: 1, line: 'solid', pattern: 'vertical' },
  },
  {
    id: 'act-grasslands',
    name: 'Native grasslands',
    about: 'Mapped native grassland patches, including natural temperate grassland; exotic grassland is left out. Jobs that touch a patch get a warning.',
    where: "vegCommunity <> 'Exotic grassland'",
    ...act('ACTGOV Grasslands'),
    service: 'ACTGOV_Grasslands/FeatureServer/0',
    fields: ['vegCommunity', 'conservationCategory', 'actConservationStatus', 'patchQuality', 'location'],
    props: (a) => ({ name: text(a.vegCommunity) ?? 'Grassland patch', category: text(a.conservationCategory), actStatus: text(a.actConservationStatus), quality: text(a.patchQuality), location: text(a.location) }),
    layer: { rule: 'warn', bufferM: 0, accuracyM: 10 },
    style: { color: '#a3a30a', weight: 1, line: 'solid', pattern: 'horizontal' },
  },
  {
    id: 'act-watercourses',
    name: 'Watercourses',
    about: 'Creeks, rivers and drainage lines. Jobs within 20 m get a warning.',
    ...act('ACTGOV WATER BODY LINE'),
    service: 'ACTGOV_WATER_BODY_LINE/FeatureServer/0',
    fields: ['WATER_BODY_NAME', 'WATER_BODY_TYPE'],
    props: (a) => ({ name: text(a.WATER_BODY_NAME) ?? `${text(a.WATER_BODY_TYPE) ?? 'Watercourse'} (unnamed)`, type: text(a.WATER_BODY_TYPE) }),
    layer: { rule: 'warn', bufferM: 20, accuracyM: 5 },
    style: { color: '#0369a1', weight: 1.5, line: 'solid', pattern: 'none' },
  },
  {
    id: 'act-gates',
    name: 'Gates',
    about: 'Gates owned or managed by the ACT Government. Shown for planning access; jobs are not checked against them.',
    ...act('ACTGOV Gate Assets'),
    service: 'ACTGOV_Gate_Assets/FeatureServer/1',
    fields: ['ASSET_ID', 'ASSET_NAME', 'ASSET_SUB_TYPE', 'LOCATION', 'OPERATIONAL_STATE'],
    props: (a) => ({ name: text(a.ASSET_NAME) ?? `Gate ${a.ASSET_ID ?? ''}`.trim(), type: text(a.ASSET_SUB_TYPE), location: text(a.LOCATION), state: text(a.OPERATIONAL_STATE) }),
    layer: { rule: 'info', bufferM: 0, accuracyM: 5, context: true },
    style: { color: '#52525b', weight: 2, line: 'solid', pattern: 'none' },
  },
];

/** The domains the catalogue reads from. The manifest must allow each (permissions.external.fetch.backend). */
export const CATALOGUE_HOSTS = [...new Set(CATALOGUE.map((entry) => new URL(entry.base).host))];

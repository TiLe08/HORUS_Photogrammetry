// Presets: PV modules, mounting systems, inverters. Manufacturer values are rounded datasheet figures
// (taken over from SETH, checked 11/2026; LONGi and Aiko added 12/2026). Always check the current datasheet before quoting.
// Module: dimensions mm, pstc W, gamma %/K, vmp/imp at STC, cells = half cells, bifi = bifaciality.
export const MODULES = [
  { id: 'trina-neg9r28-445', maker: 'Trina Solar', name: 'Vertex S+ TSM-445NEG9R.28', pstc: 445, w: 1134, h: 1762, t: 30, kg: 21.0, cells: 144, gamma: -0.30, deg1: 1.0, degN: 0.4, vmp: 44.3, imp: 10.05, voc: 52.9, bifi: 0.8, eff: 22.3 },
  { id: 'trina-neg9r28-455', maker: 'Trina Solar', name: 'Vertex S+ TSM-455NEG9R.28', pstc: 455, w: 1134, h: 1762, t: 30, kg: 21.0, cells: 144, gamma: -0.29, deg1: 1.0, degN: 0.4, vmp: 45.0, imp: 10.12, voc: 53.5, bifi: 0.8, eff: 22.8 },
  { id: 'trina-neg19rc20-620', maker: 'Trina Solar', name: 'Vertex N TSM-620NEG19RC.20', pstc: 620, w: 1134, h: 2384, t: 30, kg: 33.0, cells: 132, gamma: -0.29, deg1: 1.0, degN: 0.4, vmp: 41.4, imp: 14.99, voc: 49.6, bifi: 0.8, eff: 22.9 },
  { id: 'trina-neg21c20-710', maker: 'Trina Solar', name: 'Vertex N TSM-710NEG21C.20', pstc: 710, w: 1303, h: 2384, t: 33, kg: 38.3, cells: 132, gamma: -0.29, deg1: 1.0, degN: 0.4, vmp: 41.2, imp: 17.24, voc: 49.4, bifi: 0.8, eff: 22.9 },
  { id: 'jinko-54hl4r-440', maker: 'Jinko Solar', name: 'Tiger Neo JKM440N-54HL4R-V', pstc: 440, w: 1134, h: 1762, t: 30, kg: 21.3, cells: 108, gamma: -0.29, deg1: 1.0, degN: 0.4, vmp: 32.81, imp: 13.41, voc: 39.6, bifi: 0, eff: 22.0 },
  { id: 'jinko-66hl5-640', maker: 'Jinko Solar', name: 'Tiger Neo 3.0 JKM640N-66HL5-BDV', pstc: 640, w: 1134, h: 2382, t: 30, kg: 34.6, cells: 132, gamma: -0.28, deg1: 1.0, degN: 0.4, vmp: 40.1, imp: 15.96, voc: 48.5, bifi: 0.85, eff: 23.7 },
  { id: 'ja-jam54d40-440', maker: 'JA Solar', name: 'DeepBlue 4.0 Pro JAM54D40-440/LB', pstc: 440, w: 1134, h: 1762, t: 30, kg: 23.5, cells: 108, gamma: -0.29, deg1: 1.0, degN: 0.4, vmp: 32.9, imp: 13.37, voc: 39.4, bifi: 0.8, eff: 22.0 },
  { id: 'ja-jam72d40-590', maker: 'JA Solar', name: 'DeepBlue 4.0 Pro JAM72D40-590/MB', pstc: 590, w: 1134, h: 2333, t: 30, kg: 31.8, cells: 144, gamma: -0.29, deg1: 1.0, degN: 0.4, vmp: 43.75, imp: 13.49, voc: 52.5, bifi: 0.8, eff: 22.3 },
  { id: 'longi-lr754hth-450', maker: 'LONGi', name: 'Hi-MO X6 LR7-54HTH-450M', pstc: 450, w: 1134, h: 1800, t: 30, kg: 21.6, cells: 108, gamma: -0.28, deg1: 1.0, degN: 0.4, vmp: 33.5, imp: 13.43, voc: 40.2, bifi: 0, eff: 22.0 },
  { id: 'aiko-a460-mah54mw', maker: 'Aiko', name: 'Neostar 2P AIKO-A460-MAH54Mw', pstc: 460, w: 1134, h: 1762, t: 30, kg: 20.8, cells: 108, gamma: -0.26, deg1: 1.0, degN: 0.35, vmp: 34.4, imp: 13.38, voc: 40.9, bifi: 0, eff: 23.0 },
];
// Generic templates for custom modules
export const MODULE_TEMPLATES = [
  { id: 'gen-108', maker: 'Generic', name: 'Generic 108 half-cell (1762×1134)', pstc: 440, w: 1134, h: 1762, t: 30, kg: 21, cells: 108, gamma: -0.30, deg1: 1.0, degN: 0.4, vmp: 33, imp: 13.3, voc: 39.5, bifi: 0, eff: 22 },
  { id: 'gen-132', maker: 'Generic', name: 'Generic 132 half-cell (2382×1134)', pstc: 620, w: 1134, h: 2382, t: 30, kg: 33, cells: 132, gamma: -0.29, deg1: 1.0, degN: 0.4, vmp: 41, imp: 15.1, voc: 49.5, bifi: 0.8, eff: 23 },
  { id: 'gen-144', maker: 'Generic', name: 'Generic 144 half-cell (2278×1134)', pstc: 580, w: 1134, h: 2278, t: 30, kg: 28, cells: 144, gamma: -0.30, deg1: 1.0, degN: 0.4, vmp: 43.7, imp: 13.3, voc: 52, bifi: 0, eff: 22.4 },
  { id: 'gen-thinfilm', maker: 'Generic', name: 'Generic glass-glass facade (1600×1000)', pstc: 300, w: 1000, h: 1600, t: 8, kg: 25, cells: 120, gamma: -0.32, deg1: 1.0, degN: 0.5, vmp: 34, imp: 8.8, voc: 41, bifi: 0, eff: 18.8 },
];
/* Mounting systems.
   type: parallel (in the surface plane) | south (tilted tables facing one azimuth) | eastwest (back-to-back pairs)
   faces: surface classes it fits. standoff = height of the lower module edge above the surface (m).
   rowGap: m or 'auto' (from the limiting sun elevation, see shadeAngle). modulesHigh = module rows per table.
   u0/u1: Faiman heat transfer (W/m²K, W/m²K per m/s) for the module temperature. */
export const MOUNTS = [
  { id: 'k2-crossrail', maker: 'K2 Systems', name: 'CrossRail (pitched roof, parallel)', type: 'parallel', faces: ['roof', 'flat_roof'], tilt: 0, standoff: 0.10, colGap: 0.02, rowGap: 0.02, orient: 'portrait', modulesHigh: 1, edgeGap: 0.3, u0: 20, u1: 3.0 },
  { id: 'k2-speedrail', maker: 'K2 Systems', name: 'SpeedRail (trapezoidal sheet, parallel)', type: 'parallel', faces: ['roof', 'flat_roof'], tilt: 0, standoff: 0.07, colGap: 0.02, rowGap: 0.02, orient: 'portrait', modulesHigh: 1, edgeGap: 0.3, u0: 19, u1: 2.5 },
  { id: 'k2-sdome610', maker: 'K2 Systems', name: 'S-Dome 6.10 (flat roof south, 10°)', type: 'south', faces: ['flat_roof', 'field', 'paved'], tilt: 10, standoff: 0.10, colGap: 0.02, rowGap: 0.15, orient: 'landscape', modulesHigh: 1, edgeGap: 0.5, u0: 22, u1: 3.5 },
  { id: 'k2-sdome615', maker: 'K2 Systems', name: 'S-Dome 6.15 (flat roof south, 15°)', type: 'south', faces: ['flat_roof', 'field', 'paved'], tilt: 15, standoff: 0.10, colGap: 0.02, rowGap: 0.45, orient: 'landscape', modulesHigh: 1, edgeGap: 0.5, u0: 23, u1: 4.0 },
  { id: 'k2-ddome610', maker: 'K2 Systems', name: 'D-Dome 6.10 (flat roof east/west, 10°)', type: 'eastwest', faces: ['flat_roof', 'field', 'paved'], tilt: 10, standoff: 0.10, colGap: 0.02, rowGap: 0.25, ridgeGap: 0.05, orient: 'landscape', modulesHigh: 1, edgeGap: 0.5, u0: 21, u1: 3.0 },
  { id: 'k2-tiltup', maker: 'K2 Systems', name: 'TiltUp Vento (tilted 15 to 35°)', type: 'south', faces: ['flat_roof', 'roof', 'field', 'paved'], tilt: 30, standoff: 0.15, colGap: 0.02, rowGap: 'auto', orient: 'portrait', modulesHigh: 1, edgeGap: 0.5, u0: 25, u1: 5.5 },
  { id: 'k2-terragrid', maker: 'K2 Systems', name: 'TerraGrid (ground mount, 2 portrait)', type: 'south', faces: ['field', 'paved'], tilt: 20, standoff: 0.8, colGap: 0.02, rowGap: 'auto', orient: 'portrait', modulesHigh: 2, edgeGap: 2.0, u0: 25, u1: 6.84 },
  { id: 'twerk-triton-s15', maker: 'T.Werk', name: 'TRITON south 15°', type: 'south', faces: ['flat_roof', 'field', 'paved'], tilt: 15, standoff: 0.12, colGap: 0.02, rowGap: 0.40, orient: 'landscape', modulesHigh: 1, edgeGap: 0.5, u0: 23, u1: 4.0 },
  { id: 'twerk-triton-ow10', maker: 'T.Werk', name: 'TRITON east/west 10°', type: 'eastwest', faces: ['flat_roof', 'field', 'paved'], tilt: 10, standoff: 0.12, colGap: 0.02, rowGap: 0.25, ridgeGap: 0.04, orient: 'landscape', modulesHigh: 1, edgeGap: 0.5, u0: 21, u1: 3.0 },
  { id: 'gen-parallel', maker: 'Generic', name: 'Generic roof parallel', type: 'parallel', faces: ['roof', 'flat_roof'], tilt: 0, standoff: 0.10, colGap: 0.02, rowGap: 0.02, orient: 'portrait', modulesHigh: 1, edgeGap: 0.3, u0: 20, u1: 3.0 },
  { id: 'gen-roof-south', maker: 'Generic', name: 'Generic flat roof south', type: 'south', faces: ['flat_roof', 'roof'], tilt: 15, standoff: 0.15, colGap: 0.02, rowGap: 'auto', orient: 'landscape', modulesHigh: 1, edgeGap: 0.5, u0: 23, u1: 4.0 },
  { id: 'gen-roof-ew', maker: 'Generic', name: 'Generic flat roof east/west', type: 'eastwest', faces: ['flat_roof'], tilt: 10, standoff: 0.10, colGap: 0.02, rowGap: 0.3, ridgeGap: 0.05, orient: 'landscape', modulesHigh: 1, edgeGap: 0.5, u0: 21, u1: 3.0 },
  { id: 'gen-field-south', maker: 'Generic', name: 'Generic ground mount south (2 portrait)', type: 'south', faces: ['field', 'paved'], tilt: 20, standoff: 0.8, colGap: 0.02, rowGap: 'auto', orient: 'portrait', modulesHigh: 2, edgeGap: 3.0, u0: 25, u1: 6.84 },
  { id: 'gen-field-ew', maker: 'Generic', name: 'Generic ground mount east/west (2 landscape)', type: 'eastwest', faces: ['field', 'paved'], tilt: 12, standoff: 0.6, colGap: 0.02, rowGap: 2.5, ridgeGap: 0.1, orient: 'landscape', modulesHigh: 2, edgeGap: 3.0, u0: 25, u1: 6.84 },
  { id: 'gen-facade', maker: 'Generic', name: 'Facade, flush (rear-ventilated)', type: 'parallel', faces: ['facade'], tilt: 0, standoff: 0.10, colGap: 0.02, rowGap: 0.02, orient: 'portrait', modulesHigh: 1, edgeGap: 0.3, u0: 18, u1: 2.5 },
];
export const INVERTERS = [
  { id: 'sg-10rt', maker: 'Sungrow', name: 'SG10RT', pac: 10000, etaEu: 98.1 },
  { id: 'sg-110cx', maker: 'Sungrow', name: 'SG110CX', pac: 110000, etaEu: 98.5 },
  { id: 'sg-350hx', maker: 'Sungrow', name: 'SG350HX', pac: 320000, etaEu: 98.8 },
  { id: 'sma-stp10', maker: 'SMA', name: 'Sunny Tripower 10.0', pac: 10000, etaEu: 97.6 },
  { id: 'sma-stpx25', maker: 'SMA', name: 'Sunny Tripower X 25', pac: 25000, etaEu: 97.8 },
  { id: 'sma-core2', maker: 'SMA', name: 'Sunny Tripower CORE2 110', pac: 110000, etaEu: 98.4 },
  { id: 'hw-10ktl', maker: 'Huawei', name: 'SUN2000-10KTL-M1', pac: 10000, etaEu: 98.1 },
  { id: 'hw-50ktl', maker: 'Huawei', name: 'SUN2000-50KTL-M3', pac: 50000, etaEu: 98.5 },
  { id: 'hw-115ktl', maker: 'Huawei', name: 'SUN2000-115KTL-M2', pac: 100000, etaEu: 98.6 },
  { id: 'fronius-tauro-50', maker: 'Fronius', name: 'Tauro 50-3-D', pac: 50000, etaEu: 98.2 },
];
export const SURFACE_COLORS = { roof: '#e0703a', flat_roof: '#c75bd6', facade: '#3ac7e0', field: '#9ad13a', paved: '#b0b6bd', other: '#777777', glazing: '#5aa0ff' };

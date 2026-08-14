export type FighterPlanformPoint = readonly [longitudinal: number, lateral: number];

export const STEALTH_FIGHTER_AIRFRAME: readonly FighterPlanformPoint[] = [
  [1.78, 0],
  [1.2, -0.22],
  [0.58, -0.34],
  [0.08, -0.47],
  [-0.26, -1.32],
  [-0.72, -1.28],
  [-0.96, -0.5],
  [-1.55, -0.32],
  [-1.63, 0],
  [-1.55, 0.32],
  [-0.96, 0.5],
  [-0.72, 1.28],
  [-0.26, 1.32],
  [0.08, 0.47],
  [0.58, 0.34],
  [1.2, 0.22],
] as const;

export const STEALTH_FIGHTER_SPINE: readonly FighterPlanformPoint[] = [
  [1.62, 0],
  [1.08, -0.18],
  [0.42, -0.27],
  [-0.42, -0.25],
  [-1.5, -0.18],
  [-1.59, 0],
  [-1.5, 0.18],
  [-0.42, 0.25],
  [0.42, 0.27],
  [1.08, 0.18],
] as const;

export const STEALTH_FIGHTER_TAILPLANE: readonly FighterPlanformPoint[] = [
  [-0.92, 0.2],
  [-1.22, 0.38],
  [-1.46, 0.92],
  [-1.73, 0.87],
  [-1.58, 0.25],
] as const;

export const STEALTH_FIGHTER_FIN_PROFILE: readonly FighterPlanformPoint[] = [
  [-1.38, 0],
  [-0.62, 0],
  [-0.88, 0.72],
  [-1.28, 0.6],
] as const;

export const STEALTH_FIGHTER_FIN_CANT_RADIANS = 0.31;
export const STEALTH_FIGHTER_ENGINE_OFFSETS = [-0.19, 0.19] as const;

/** Short mall maps keep a button per floor. Taller venues use one compact row. */
export const COMPACT_FLOOR_LIMIT = 8;

export function usesCompactFloorBar(floorCount) {
  return Number(floorCount) > COMPACT_FLOOR_LIMIT;
}

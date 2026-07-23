export interface Unit {
  id: string
  /** Points a 100-rated unit adds over a 50-rated (league-average) one. */
  swing: number
}

export type UnitRatings = Record<string, number>

/** Team strength in points, relative to a league-average team, from unit ratings on a 0-100 scale. */
export function teamStrength(ratings: UnitRatings, units: Unit[]): number {
  return units.reduce((sum, u) => sum + ((ratings[u.id] ?? 50) - 50) * (u.swing / 50), 0)
}

/**
 * Projected margin for team A over team B.
 * `homeFieldAdvantage` should already carry the sign for which side is home
 * (positive favors A, negative favors B, 0 for neutral site).
 */
export function projectedMargin(
  strengthA: number,
  strengthB: number,
  homeFieldAdvantage = 0,
  situational = 0,
): number {
  return strengthA - strengthB + homeFieldAdvantage + situational
}

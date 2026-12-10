import { standardizeVenueName } from './venue-mappings'

export type MatchVenue = string | { key?: string; name?: string } | null

/** The MNP season CSV has week,date,away,home,venue (no header). */
export function venueFromMatchesCsv(csv: string, season: number, matchKey: string): string | null {
  for (const line of csv.split(/\r?\n/)) {
    const [week, date, away, home, venue] = line.split(',').map(value => value.trim())
    if (!/^\d+$/.test(week) || !/^\d{8}$/.test(date) || !away || !home || !venue) continue
    if (`mnp-${season}-${week}-${away}-${home}`.toLowerCase() === matchKey.toLowerCase()) return venue
  }
  return null
}

export function fixtureVenue(venue: MatchVenue | undefined, names: Record<string, string>): string | null {
  const value = (typeof venue === 'string' ? venue : venue?.name || venue?.key)?.trim()
  if (!value || /^(TBD|TBA|NAV)$/i.test(value)) return null
  return standardizeVenueName(names[value.toUpperCase()] ?? value)
}

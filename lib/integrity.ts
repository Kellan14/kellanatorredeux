import { fetchAllRecords } from '@/lib/supabase'
import { applyNameMappings } from '@/lib/apply-name-mappings'
import { applySubLinks } from '@/lib/apply-sub-links'
import { applyAndTrackKeyMapping } from '@/lib/apply-key-mappings'

const ARCHIVE_API = 'https://api.github.com/repos/Invader-Zim/mnp-data-archive/contents'

export interface HealResult {
  healedNames: number
  healedKeys: number
  healedSubLinks: number
}

export type CoverageSource = 'archive' | 'reference' | 'none'

export interface SeasonCoverage {
  season: number
  source: CoverageSource // where this season is validated from
  dbCount: number
  refCount: number // matches in the source (archive or reference)
  missing: string[] // in source, not in DB
  orphan: string[] // in DB matches, not in source
  gameless: string[] // in DB matches but with 0 games (forfeits/byes) — informational
  unverified?: boolean // no source available (e.g. season 13)
}

export interface CoverageResult {
  seasons: SeasonCoverage[]
  duplicateGames: { match_key: string; round_number: number; game_number: number; count: number }[]
  missingTotal: number
  orphanTotal: number
  gamelessTotal: number
}

/** Lowest season the sync/GitHub archive covers. Below this, use the reference. */
const ARCHIVE_MIN_SEASON = 14

interface DbMatch { match_key: string; week: number | null; home_team: string | null; away_team: string | null }
interface RefKey { week: number | null; home_team: string | null; away_team: string | null }

/** Natural key for reference reconciliation (legacy match_keys are irregular). */
function naturalKey(m: { week: number | null; home_team: string | null; away_team: string | null }): string {
  return `${m.week ?? ''}|${(m.home_team ?? '').trim()}|${(m.away_team ?? '').trim()}`
}
function naturalLabel(m: RefKey): string {
  return `wk${m.week ?? '?'} ${m.home_team ?? '?'} vs ${m.away_team ?? '?'}`
}

/** Re-apply every recorded edit so the DB reflects our history. Idempotent. */
export async function healEdits(supabase: any): Promise<HealResult> {
  const healedNames = await applyNameMappings(supabase)

  let healedKeys = 0
  try {
    const { data: keyMaps } = await supabase.from('player_key_mappings').select('from_key, to_key')
    for (const km of keyMaps || []) {
      healedKeys += await applyAndTrackKeyMapping(supabase, km.from_key, km.to_key)
    }
  } catch { /* table may be absent */ }

  const healedSubLinks = await applySubLinks(supabase)

  return { healedNames, healedKeys, healedSubLinks }
}

/** List archive match keys for a season (filename minus .json), or null if the
 *  season folder isn't in the archive repo. */
async function archiveMatchKeys(season: number): Promise<string[] | null> {
  try {
    const res = await fetch(`${ARCHIVE_API}/season-${season}/matches`, {
      cache: 'no-store',
      headers: { Accept: 'application/vnd.github.v3+json' },
    })
    if (!res.ok) return null
    const files = await res.json()
    if (!Array.isArray(files)) return null
    return files
      .filter((f: any) => typeof f.name === 'string' && f.name.endsWith('.json'))
      .map((f: any) => f.name.replace(/\.json$/, ''))
  } catch {
    return null
  }
}

/**
 * Reconcile DB match coverage per season against the best available source:
 *   - seasons >= 14  → the GitHub archive (by match_key)
 *   - seasons 2-12   → the mnp_reference_games table (by natural key, since
 *                      legacy match_keys are irregular)
 *   - otherwise (e.g. season 13) → no source, reported as `unverified`.
 * Match existence is checked against the `matches` table (NOT games), so
 * forfeit/bye matches that legitimately have no games are reported as
 * `gameless` (informational) rather than falsely "missing".
 */
export async function checkCoverage(supabase: any, seasons: number[]): Promise<CoverageResult> {
  const result: CoverageResult = { seasons: [], duplicateGames: [], missingTotal: 0, orphanTotal: 0, gamelessTotal: 0 }

  for (const season of seasons) {
    // DB matches for this season (authoritative "the DB has this match").
    const dbMatches = await fetchAllRecords<DbMatch>(
      () => supabase.from('matches').select('match_key, week, home_team, away_team').eq('season', season).order('id', { ascending: true })
    )
    const dbMatchKeys = new Set<string>()
    const dbNatural = new Set<string>()
    for (const m of dbMatches) {
      if (m.match_key) dbMatchKeys.add(m.match_key)
      dbNatural.add(naturalKey(m))
    }

    // Games: which match_keys have games (for gameless) + duplicate detection.
    const gameRows = await fetchAllRecords<{ match_key: string; round_number: number; game_number: number }>(
      () => supabase.from('games').select('match_key, round_number, game_number').eq('season', season).order('id', { ascending: true })
    )
    const keysWithGames = new Set<string>()
    const gameSeen = new Map<string, number>()
    for (const r of gameRows) {
      if (r.match_key) keysWithGames.add(r.match_key)
      const gk = `${r.match_key}|${r.round_number}|${r.game_number}`
      gameSeen.set(gk, (gameSeen.get(gk) || 0) + 1)
    }
    Array.from(gameSeen.entries()).forEach(([gk, count]) => {
      if (count > 1) {
        const [match_key, round_number, game_number] = gk.split('|')
        result.duplicateGames.push({ match_key, round_number: +round_number, game_number: +game_number, count })
      }
    })

    // Matches present in the DB but with no games — forfeits/byes (informational).
    const gameless = Array.from(dbMatchKeys).filter((k) => !keysWithGames.has(k))

    let source: CoverageSource
    let refCount = 0
    let missing: string[] = []
    let orphan: string[] = []
    let unverified = false

    const archiveKeys = season >= ARCHIVE_MIN_SEASON ? await archiveMatchKeys(season) : null
    if (archiveKeys !== null) {
      source = 'archive'
      refCount = archiveKeys.length
      const archiveSet = new Set(archiveKeys)
      missing = archiveKeys.filter((k) => !dbMatchKeys.has(k))
      orphan = Array.from(dbMatchKeys).filter((k) => !archiveSet.has(k))
    } else {
      const refKeys = await referenceKeys(supabase, season)
      if (refKeys !== null) {
        source = 'reference'
        refCount = refKeys.size
        missing = Array.from(refKeys.values())
          .filter((r) => !dbNatural.has(naturalKey(r)))
          .map(naturalLabel)
        const refSet = new Set(Array.from(refKeys.values()).map(naturalKey))
        orphan = dbMatches.filter((m) => !refSet.has(naturalKey(m))).map(naturalLabel)
      } else {
        source = 'none'
        unverified = true
      }
    }

    result.missingTotal += missing.length
    result.orphanTotal += orphan.length
    result.gamelessTotal += gameless.length
    result.seasons.push({ season, source, dbCount: dbMatchKeys.size, refCount, missing, orphan, gameless, unverified })
  }

  return result
}

/** Distinct reference matches for a season (natural keys), or null if the
 *  reference table has no rows for that season. */
async function referenceKeys(supabase: any, season: number): Promise<Map<string, RefKey> | null> {
  const rows = await fetchAllRecords<RefKey>(
    () => supabase.from('mnp_reference_games').select('week, home_team, away_team').eq('season', season).order('id', { ascending: true })
  )
  if (!rows || rows.length === 0) return null
  const map = new Map<string, RefKey>()
  for (const r of rows) map.set(naturalKey(r), { week: r.week, home_team: r.home_team, away_team: r.away_team })
  return map
}

/** Seasons present in the games table (min..max). */
export async function getDbSeasons(supabase: any): Promise<number[]> {
  const { data: maxRow } = await supabase.from('games').select('season').order('season', { ascending: false }).limit(1)
  const { data: minRow } = await supabase.from('games').select('season').order('season', { ascending: true }).limit(1)
  const max = maxRow?.[0]?.season ?? 0
  const min = minRow?.[0]?.season ?? max
  const seasons: number[] = []
  for (let s = min; s <= max; s++) seasons.push(s)
  return seasons
}

// --- team labels -------------------------------------------------------------
//
// Two columns on `games` are wrong for older seasons, and they have to be
// fixed together:
//
//   player_N_team   inverted for s2-12, s14-16 and s18 -- every player carries
//                   the OPPOSING team's code. player_match_participation holds
//                   the real value.
//   home_team /     long team names for s2-10 (mixed in s11-12) where every
//   away_team       other season uses the short code.
//
// Fixing only the first would make things worse rather than better: several
// consumers compare the two columns directly, so roster codes sitting beside
// long names would leave top-picks-cache collecting nothing at all and
// player-machine-stats naming the wrong opponent. The short codes come from
// the match_key, whose last two segments are always away-then-home across
// every key format the table uses; checked against the roster that holds for
// 70,252 of 70,604 games.
//
// `games` is derived data -- mnp_reference_games and the GitHub archive are
// the untouched originals -- so this is re-derivable rather than destructive.

export interface TeamLabelSeason {
  season: number
  games: number
  /** player_N_team cells disagreeing with the roster. */
  labelsWrong: number
  /** home_team / away_team cells not stored as the short code. */
  teamColumnsWrong: number
  /** Cells with no roster row; left alone rather than guessed. */
  uncovered: number
  /** Games whose teams were recovered from the long names, not the match_key. */
  resolvedByName: number
  /** Games with two rostered teams we still could not line up; skipped. */
  exceptions: number
  /** Games that are not a two-team league fixture at all; skipped by design. */
  nonLeague: number
  /** Games actually written (0 on a dry run). */
  rowsChanged: number
  /** Plain-language summary of what was wrong with this season. */
  problem: string
}

export interface TeamLabelResult {
  seasons: TeamLabelSeason[]
  labelsWrongTotal: number
  teamColumnsWrongTotal: number
  uncoveredTotal: number
  resolvedByNameTotal: number
  exceptionsTotal: number
  nonLeagueTotal: number
  rowsChanged: number
  cellsChanged: number
  dryRun: boolean
}

interface TeamLabelGame {
  id: number
  season: number
  match_key: string
  home_team: string | null
  away_team: string | null
  [slot: string]: any
}

const SLOTS = [1, 2, 3, 4] as const

/**
 * Away and home codes from a match_key. Every format the archive has used
 * ends in -away-home, whatever precedes it (s24-5-twc-dcv, wk1-tsv-tnd,
 * castle-civil-war). Only trusted once it agrees with the match roster.
 */
function codesFromMatchKey(matchKey: string | null): { away: string; home: string } | null {
  const parts = String(matchKey || '').split('-')
  if (parts.length < 2) return null
  return {
    away: parts[parts.length - 2].toUpperCase(),
    home: parts[parts.length - 1].toUpperCase(),
  }
}

const normName = (value: string | null) => String(value || '').trim().toLowerCase()

async function loadTeamTruth(supabase: any) {
  const rows = await fetchAllRecords<{ match_key: string; player_name: string; team: string }>(
    () => supabase.from('player_match_participation').select('match_key, player_name, team')
  )
  const byPlayer = new Map<string, string>()
  const byMatch = new Map<string, Set<string>>()
  for (const row of rows) {
    if (!row.match_key || !row.player_name) continue
    byPlayer.set(`${row.match_key}|${row.player_name}`, row.team)
    let set = byMatch.get(row.match_key)
    if (!set) { set = new Set(); byMatch.set(row.match_key, set) }
    set.add(row.team)
  }
  return { byPlayer, byMatch }
}

async function loadTeamGames(supabase: any): Promise<TeamLabelGame[]> {
  const columns = 'id, season, match_key, home_team, away_team, '
    + SLOTS.map(i => `player_${i}_name, player_${i}_team`).join(', ')
  return fetchAllRecords<TeamLabelGame>(() => supabase.from('games').select(columns))
}

/** Does this match_key's parse agree with who actually played? */
function keyAgrees(codes: { away: string; home: string } | null, roster: Set<string> | undefined) {
  return !!codes && !!roster && roster.size === 2 && roster.has(codes.away) && roster.has(codes.home)
}

/**
 * Learns "Pants Optional" -> "CPO" from the games whose match_key already
 * agrees with the roster. Early seasons stored long names in home_team /
 * away_team and short codes in the key, so the overlap between the two eras
 * is itself the lookup table -- no hand-maintained alias list to go stale.
 */
function learnNameCodes(games: TeamLabelGame[], byMatch: Map<string, Set<string>>) {
  const counts = new Map<string, Map<string, number>>()
  const add = (name: string | null, code: string) => {
    const key = normName(name)
    if (!key) return
    let inner = counts.get(key)
    if (!inner) { inner = new Map(); counts.set(key, inner) }
    inner.set(code, (inner.get(code) ?? 0) + 1)
  }
  for (const game of games) {
    const codes = codesFromMatchKey(game.match_key)
    if (!keyAgrees(codes, byMatch.get(game.match_key))) continue
    add(game.home_team, codes!.home)
    add(game.away_team, codes!.away)
  }
  // A name that drifted between codes keeps its dominant one; the roster check
  // at the call site is what actually guarantees the choice is right.
  const nameToCode = new Map<string, string>()
  for (const [name, inner] of Array.from(counts.entries())) {
    const best = Array.from(inner.entries()).sort((a, b) => b[1] - a[1])[0]
    if (best) nameToCode.set(name, best[0])
  }
  return nameToCode
}

function describe(row: TeamLabelSeason): string {
  const parts: string[] = []
  if (row.labelsWrong) parts.push(`${row.labelsWrong} player team labels carried the wrong team`)
  if (row.teamColumnsWrong) parts.push(`${row.teamColumnsWrong} home/away values were not the short team code`)
  let text = parts.length ? parts.join('; ') + '.' : 'Nothing wrong.'
  if (row.resolvedByName) {
    text += ` ${row.resolvedByName} games had a match_key that disagreed with the roster;`
      + ' their teams came from the long names in home_team / away_team instead.'
  }
  if (row.uncovered) text += ` ${row.uncovered} cells have no roster row and were left alone.`
  if (row.nonLeague) {
    text += ` ${row.nonLeague} games are not two-team league fixtures (no roster, or players from many teams)`
      + ' and were left alone.'
  }
  if (row.exceptions) text += ` ${row.exceptions} games could not be lined up with their roster and were skipped.`
  return text
}

/**
 * One pass over every season, fixing both the player_N_team labels and the
 * home_team / away_team codes together.
 *
 * They have to move together: top-picks-cache decides which side picked a
 * machine by comparing player_N_team against home_team / away_team, so
 * rewriting one column and not the other would leave the cache collecting
 * nothing. Teams come from player_match_participation, which is imported from
 * the archive lineups and is the league's own record of who played for whom.
 *
 * Nothing is guessed. A game is only rewritten when the match has exactly two
 * rostered teams and we can say which of them was home, either from the
 * match_key or from the long names. Everything else is reported, not touched.
 */
export async function scanTeamLabels(supabase: any, apply: boolean): Promise<TeamLabelResult> {
  const { byPlayer, byMatch } = await loadTeamTruth(supabase)
  const games = await loadTeamGames(supabase)
  const nameToCode = learnNameCodes(games, byMatch)

  const bySeason = new Map<number, TeamLabelSeason>()
  const updates: { id: number; patch: Record<string, string> }[] = []
  let cellsChanged = 0

  for (const game of games) {
    let row = bySeason.get(game.season)
    if (!row) {
      row = {
        season: game.season, games: 0, labelsWrong: 0, teamColumnsWrong: 0, uncovered: 0,
        resolvedByName: 0, exceptions: 0, nonLeague: 0, rowsChanged: 0, problem: '',
      }
      bySeason.set(game.season, row)
    }
    row.games += 1

    // A fixture without exactly two rostered teams is not a league match --
    // s8-eos-1 is an end-of-season event whose players come from eight teams
    // and whose source names them "Home 1" / "Away 1". There is no correct
    // label to write, so it is counted and left exactly as imported.
    const roster = byMatch.get(game.match_key)
    if (!roster || roster.size !== 2) { row.nonLeague += 1; continue }

    let codes = codesFromMatchKey(game.match_key)
    let viaName = false
    if (!keyAgrees(codes, roster)) {
      const home = nameToCode.get(normName(game.home_team))
      const away = nameToCode.get(normName(game.away_team))
      if (home && away && home !== away && roster.has(home) && roster.has(away)) {
        codes = { home, away }
        viaName = true
      } else {
        row.exceptions += 1
        continue
      }
    }
    if (viaName) row.resolvedByName += 1

    const patch: Record<string, string> = {}
    if (game.home_team !== codes!.home) { patch.home_team = codes!.home; row.teamColumnsWrong += 1 }
    if (game.away_team !== codes!.away) { patch.away_team = codes!.away; row.teamColumnsWrong += 1 }

    for (const slot of SLOTS) {
      const name = game[`player_${slot}_name`]
      if (!name) continue
      const expected = byPlayer.get(`${game.match_key}|${name}`)
      if (expected === undefined) { row.uncovered += 1; continue }
      if (expected === game[`player_${slot}_team`]) continue
      patch[`player_${slot}_team`] = expected
      row.labelsWrong += 1
    }

    const changed = Object.keys(patch).length
    if (!changed) continue
    cellsChanged += changed
    row.rowsChanged += 1
    updates.push({ id: game.id, patch })
  }

  if (apply) {
    // Tens of thousands of rows, but far fewer distinct corrections: both sides
    // of a match get the same home/away codes, and whole slates of games get
    // the same label flip. Grouping identical patches turns one request per row
    // into one per correction, which is the difference between minutes and the
    // better part of an hour.
    const byPatch = new Map<string, number[]>()
    for (const update of updates) {
      const signature = JSON.stringify(update.patch)
      let ids = byPatch.get(signature)
      if (!ids) { ids = []; byPatch.set(signature, ids) }
      ids.push(update.id)
    }
    const calls: (() => Promise<any>)[] = []
    const IDS_PER_CALL = 200
    for (const [signature, ids] of Array.from(byPatch.entries())) {
      const patch = JSON.parse(signature)
      for (let index = 0; index < ids.length; index += IDS_PER_CALL) {
        const slice = ids.slice(index, index + IDS_PER_CALL)
        calls.push(() => supabase.from('games').update(patch).in('id', slice))
      }
    }
    const CONCURRENCY = 12
    for (let index = 0; index < calls.length; index += CONCURRENCY) {
      const results = await Promise.all(calls.slice(index, index + CONCURRENCY).map(call => call()))
      for (const result of results) {
        if (result?.error) throw new Error(`games update failed: ${result.error.message}`)
      }
    }
  } else {
    for (const row of Array.from(bySeason.values())) row.rowsChanged = 0
  }

  const seasons = Array.from(bySeason.values()).sort((a, b) => a.season - b.season)
  for (const row of seasons) row.problem = describe(row)
  const sum = (pick: (s: TeamLabelSeason) => number) => seasons.reduce((n, s) => n + pick(s), 0)
  return {
    seasons,
    labelsWrongTotal: sum(s => s.labelsWrong),
    teamColumnsWrongTotal: sum(s => s.teamColumnsWrong),
    uncoveredTotal: sum(s => s.uncovered),
    resolvedByNameTotal: sum(s => s.resolvedByName),
    exceptionsTotal: sum(s => s.exceptions),
    nonLeagueTotal: sum(s => s.nonLeague),
    rowsChanged: updates.length,
    cellsChanged,
    dryRun: !apply,
  }
}

/** Diagnose without writing. */
export const checkTeamLabels = (supabase: any) => scanTeamLabels(supabase, false)

/** Repair every season in one pass. */
export const repairTeamLabels = (supabase: any, dryRun: boolean) => scanTeamLabels(supabase, !dryRun)

// ---------------------------------------------------------------------------
// Which side of a match a player was on
// ---------------------------------------------------------------------------

export interface RosterSideSeason {
  season: number
  /** Rows checked against a reference slot. */
  checked: number
  /** Rows corrected: the stored team contradicted the slot the player sat in. */
  wrong: number
  /** Contradictions left alone because the player's own season did not corroborate them. */
  uncorroborated: number
  rowsChanged: number
  problem: string
}

export interface RosterSideCorrection {
  id: number
  season: number
  match_key: string
  player_name: string
  from: string
  to: string
}

export interface RosterSideResult {
  seasons: RosterSideSeason[]
  checkedTotal: number
  wrongTotal: number
  uncorroboratedTotal: number
  /** Reference games whose match_key codes are not the teams that played. */
  unusableGames: number
  corrections: RosterSideCorrection[]
  rowsChanged: number
  dryRun: boolean
}

interface ReferenceGame {
  season: number
  match_key: string
  round_number: number | null
  [slot: string]: any
}

interface ParticipationRow {
  id: number
  player_name: string
  team: string | null
  season: number
  match_key: string
  is_sub: boolean | null
}

/** The reference annotates a fill-in as "Name (sub)"; the roster stores the flag. */
const stripSubMarker = (value: string | null) => String(value || '').replace(/\s*\(sub\)\s*$/i, '').trim()

/**
 * Which team a reference slot belongs to.
 *
 * Legacy seasons run R1/R4 doubles and R2/R3 singles, the away team picks R1
 * and R3 and the home team picks R2 and R4, and the reference lists the
 * picking side in the odd slots. So the slot a player sits in says which side
 * they played for. R5 is a tiebreaker whose slot ordering was never
 * established, so it is not used here.
 */
function slotTeam(round: number, slot: number, away: string, home: string): string {
  const picking = round === 1 || round === 3 ? away : home
  const responding = picking === away ? home : away
  return slot % 2 === 1 ? picking : responding
}

/**
 * Finds roster rows that put a player on the wrong side of a match.
 *
 * `player_match_participation` is what every team-facing number is built from,
 * including games.player_N_team. Some legacy matches had players attributed to
 * their opponent, which shows up as a player appearing to have played for a
 * team they were never on -- and as a lopsided roster, since the players move
 * to one side without leaving the other.
 *
 * Three guards keep this from inventing corrections:
 *
 *  - The match_key is only trusted when both codes it yields are teams that
 *    actually played. That drops the matches whose key names a since-renamed
 *    code (the keys saying TND where the roster says TDY) and the intra-club
 *    "civil war" keys, whose last two segments are not team codes at all.
 *  - Substitutes are skipped. A sub legitimately plays for a team they are not
 *    on, so a disagreement there is expected rather than wrong.
 *  - A correction is only applied when the player's own other matches that
 *    season agree with it. A disagreement the player's season does not
 *    corroborate is reported instead, because a genuine mid-season move looks
 *    the same from inside one match.
 */
export async function scanRosterSides(supabase: any, apply: boolean): Promise<RosterSideResult> {
  const reference = await fetchAllRecords<ReferenceGame>(
    () => supabase.from('mnp_reference_games')
      .select('season, match_key, round_number, p1_name, p2_name, p3_name, p4_name')
  )
  const rows = await fetchAllRecords<ParticipationRow>(
    () => supabase.from('player_match_participation')
      .select('id, player_name, team, season, match_key, is_sub')
  )

  // The codes that actually took part, per match.
  const rosterOf = new Map<string, Set<string>>()
  for (const row of rows) {
    if (!row.team) continue
    let set = rosterOf.get(row.match_key)
    if (!set) { set = new Set(); rosterOf.set(row.match_key, set) }
    set.add(row.team)
  }

  // (match_key|player) -> the team(s) their slots imply.
  const implied = new Map<string, Set<string>>()
  let unusableGames = 0
  for (const game of reference) {
    const codes = codesFromMatchKey(game.match_key)
    const roster = rosterOf.get(game.match_key)
    if (!codes || !roster || roster.size !== 2 || !roster.has(codes.away) || !roster.has(codes.home)) {
      unusableGames += 1
      continue
    }
    const round = game.round_number
    if (round == null || round < 1 || round > 4) continue
    for (const slot of SLOTS) {
      const name = stripSubMarker(game[`p${slot}_name`])
      if (!name) continue
      const key = `${game.match_key}|${name}`
      let set = implied.get(key)
      if (!set) { set = new Set(); implied.set(key, set) }
      set.add(slotTeam(round, slot, codes.away, codes.home))
    }
  }

  const bySeasonRows = new Map<number, ParticipationRow[]>()
  for (const row of rows) {
    let list = bySeasonRows.get(row.season)
    if (!list) { list = []; bySeasonRows.set(row.season, list) }
    list.push(row)
  }

  // A player's team that season, with the match under test left out so the
  // row being judged cannot vote for itself.
  const dominantCache = new Map<string, Map<string, { team: string; count: number }>>()
  const dominantFor = (season: number, exclude: string) => {
    const cacheKey = `${season}|${exclude}`
    const cached = dominantCache.get(cacheKey)
    if (cached) return cached
    const votes = new Map<string, Map<string, number>>()
    for (const row of bySeasonRows.get(season) ?? []) {
      if (row.match_key === exclude || !row.team) continue
      let inner = votes.get(row.player_name)
      if (!inner) { inner = new Map(); votes.set(row.player_name, inner) }
      inner.set(row.team, (inner.get(row.team) ?? 0) + 1)
    }
    const out = new Map<string, { team: string; count: number }>()
    for (const [name, inner] of Array.from(votes.entries())) {
      const best = Array.from(inner.entries()).sort((a, b) => b[1] - a[1])[0]
      if (best) out.set(name, { team: best[0], count: best[1] })
    }
    dominantCache.set(cacheKey, out)
    return out
  }

  const MIN_CORROBORATION = 4
  const bySeason = new Map<number, RosterSideSeason>()
  const corrections: RosterSideCorrection[] = []

  for (const row of rows) {
    if (!row.team) continue
    const set = implied.get(`${row.match_key}|${row.player_name}`)
    if (!set || set.size !== 1) continue

    let season = bySeason.get(row.season)
    if (!season) {
      season = { season: row.season, checked: 0, wrong: 0, uncorroborated: 0, rowsChanged: 0, problem: '' }
      bySeason.set(row.season, season)
    }
    season.checked += 1

    const want = Array.from(set)[0]
    if (want === row.team) continue
    if (row.is_sub) continue

    const dominant = dominantFor(row.season, row.match_key).get(row.player_name)
    if (!dominant || dominant.count < MIN_CORROBORATION || dominant.team !== want) {
      season.uncorroborated += 1
      continue
    }
    season.wrong += 1
    season.rowsChanged += 1
    corrections.push({
      id: row.id,
      season: row.season,
      match_key: row.match_key,
      player_name: row.player_name,
      from: row.team,
      to: want,
    })
  }

  if (apply) {
    const BATCH = 20
    for (let index = 0; index < corrections.length; index += BATCH) {
      const slice = corrections.slice(index, index + BATCH)
      const results = await Promise.all(slice.map(correction =>
        supabase.from('player_match_participation').update({ team: correction.to }).eq('id', correction.id)
      ))
      for (const result of results) {
        if (result?.error) throw new Error(`participation update failed: ${result.error.message}`)
      }
    }
  } else {
    for (const season of Array.from(bySeason.values())) season.rowsChanged = 0
  }

  const seasons = Array.from(bySeason.values()).sort((a, b) => a.season - b.season)
  for (const season of seasons) {
    const matches = new Set(corrections.filter(c => c.season === season.season).map(c => c.match_key))
    if (!season.wrong) {
      season.problem = season.uncorroborated
        ? `Nothing corrected. ${season.uncorroborated} rows disagree with their slot but the player's season does not corroborate a change.`
        : 'Nothing wrong.'
      continue
    }
    season.problem = `${season.wrong} roster rows put a player on their opponent's side across ${matches.size} `
      + `${matches.size === 1 ? 'match' : 'matches'}, so those players looked like they had played for a team they were never on.`
    if (season.uncorroborated) {
      season.problem += ` ${season.uncorroborated} further disagreements were left alone as uncorroborated.`
    }
  }

  const sum = (pick: (s: RosterSideSeason) => number) => seasons.reduce((n, s) => n + pick(s), 0)
  return {
    seasons,
    checkedTotal: sum(s => s.checked),
    wrongTotal: sum(s => s.wrong),
    uncorroboratedTotal: sum(s => s.uncorroborated),
    unusableGames,
    corrections,
    rowsChanged: apply ? corrections.length : 0,
    dryRun: !apply,
  }
}

/** Diagnose without writing. */
export const checkRosterSides = (supabase: any) => scanRosterSides(supabase, false)

/** Correct the roster rows. */
export const repairRosterSides = (supabase: any, dryRun: boolean) => scanRosterSides(supabase, !dryRun)

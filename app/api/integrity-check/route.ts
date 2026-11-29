import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser, isAdminUser } from '@/lib/auth'
import { healEdits, checkCoverage, getDbSeasons, checkTeamLabels, repairTeamLabels } from '@/lib/integrity'
import { invalidateAssignmentHistory } from '@/lib/strategy/assignment-history-revision'
import { fetchAllPickSourceGames, rebuildTeamPicksCache } from '@/lib/top-picks-cache'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!

/**
 * Data-integrity check.
 *
 * GET ?read=true          → return the latest stored report (public; badge/UI).
 * GET ?scope=current|full → run a check (auto-heal + archive reconcile), store a
 *                           report, and return it. Auth: CRON_SECRET header (for
 *                           the Vercel crons) OR an admin session (manual button).
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const supabase = createClient(supabaseUrl, supabaseServiceKey)

  // Cheap read for the badge / dialog.
  if (searchParams.get('read') === 'true') {
    const { data, error } = await supabase
      .from('integrity_reports')
      .select('*')
      .order('ran_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error) return NextResponse.json({ report: null, needsMigration: true })

    // Every tracked edit, newest first: the dialog shows what was changed and
    // why without needing a second endpoint.
    const { data: provenance } = await supabase
      .from('data_provenance')
      .select('batch_id, applied_at, category, entity, season_range, description, reason, source, rows_affected')
      .order('applied_at', { ascending: false })
      .limit(25)

    return NextResponse.json({ report: data || null, provenance: provenance || [] })
  }

  // Team-label diagnosis on demand. Read-only, but it scans every game, so it
  // is not folded into the badge read that runs on dialog open.
  if (searchParams.get('teamLabels') === 'true') {
    const user = await getSessionUser(request)
    if ((!user || !isAdminUser(user)) && process.env.CRON_SECRET) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const teamLabels = await checkTeamLabels(supabase)
    return NextResponse.json({ teamLabels })
  }

  // Authorize a run: cron secret header OR admin session.
  const authHeader = request.headers.get('authorization') || ''
  const isCron = !!process.env.CRON_SECRET && authHeader === `Bearer ${process.env.CRON_SECRET}`
  let triggeredBy = 'cron'
  if (!isCron) {
    const user = await getSessionUser(request)
    if (!user || !isAdminUser(user)) {
      // Allow in local dev when no cron secret is configured.
      if (process.env.CRON_SECRET) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
      }
    }
    triggeredBy = user?.email || 'manual'
  }

  const scope = searchParams.get('scope') === 'full' ? 'full' : 'current'

  try {
    // 1. Auto-heal: re-apply every recorded edit.
    const heal = await healEdits(supabase)
    if (heal.healedNames || heal.healedKeys || heal.healedSubLinks) invalidateAssignmentHistory()

    // 2. Reconcile coverage against the GitHub archive.
    let seasons: number[]
    if (scope === 'full') {
      seasons = await getDbSeasons(supabase)
    } else {
      const { data: maxRow } = await supabase.from('games').select('season').order('season', { ascending: false }).limit(1)
      seasons = maxRow?.[0]?.season ? [maxRow[0].season] : []
    }
    const coverage = await checkCoverage(supabase, seasons)

    // games.player_N_team is inverted for whole seasons. Diagnose it on every
    // run so the page always shows the current state; repairing is a separate,
    // explicitly-reasoned action (POST below).
    const teamLabels = await checkTeamLabels(supabase)

    const duplicateTotal = coverage.duplicateGames.length
    // Missing/orphan/duplicates fail the check; gameless & unverified are informational.
    const ok = coverage.missingTotal === 0 && coverage.orphanTotal === 0 && duplicateTotal === 0

    // Columns that exist on integrity_reports (gameless & per-season source live
    // inside the `seasons` JSONB, so no schema change is needed).
    const report = {
      scope: triggeredBy === 'cron' ? scope : 'manual',
      healed_names: heal.healedNames,
      healed_keys: heal.healedKeys,
      healed_sublinks: heal.healedSubLinks,
      missing_total: coverage.missingTotal,
      orphan_total: coverage.orphanTotal,
      duplicate_total: duplicateTotal,
      ok,
      seasons: coverage.seasons,
      missing: coverage.seasons.flatMap((s) => s.missing.map((m) => ({ season: s.season, match_key: m }))),
      orphan: coverage.seasons.flatMap((s) => s.orphan.map((o) => ({ season: s.season, match_key: o }))),
      duplicates: coverage.duplicateGames,
      triggered_by: triggeredBy,
      ran_at: new Date().toISOString(),
    }

    try {
      await supabase.from('integrity_reports').insert(report)
    } catch (e) {
      console.error('[integrity] failed to store report:', e)
    }

    console.log(`[integrity] scope=${scope} healed(${heal.healedNames}/${heal.healedKeys}/${heal.healedSubLinks}) missing=${coverage.missingTotal} orphan=${coverage.orphanTotal} gameless=${coverage.gamelessTotal} dup=${duplicateTotal}`)
    // gamelessTotal is returned for the UI but not stored as a column.
    return NextResponse.json({
      success: true,
      report: { ...report, gameless_total: coverage.gamelessTotal },
      teamLabels,
    })
  } catch (error) {
    console.error('[integrity] error:', error)
    return NextResponse.json({ error: 'Integrity check failed' }, { status: 500 })
  }
}

/**
 * POST — apply a tracked repair.
 *
 * Body: { action: 'fix-team-labels', seasons: number[], reason: string, dryRun?: boolean }
 *
 * Nothing is written without a reason, and every applied run inserts a
 * data_provenance row saying what changed, from what source, under what rule
 * and why. A dry run reports the same counts and writes nothing.
 */
export async function POST(request: Request) {
  const supabase = createClient(supabaseUrl, supabaseServiceKey)

  const user = await getSessionUser(request)
  if (!user || !isAdminUser(user)) {
    if (process.env.CRON_SECRET) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
  }
  const actor = user?.email || 'manual'

  let body: any
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  if (body?.action !== 'fix-team-labels') {
    return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  }

  const dryRun = body.dryRun !== false

  try {
    const result = await repairTeamLabels(supabase, dryRun)

    // The top-picks cache attributes a pick to the team whose players carry
    // the picking team's code, so it is wrong wherever the labels were. Leaving
    // it stale would just move the bad data somewhere harder to see -- rebuild
    // it as part of the repair rather than as a step someone has to remember.
    let cacheRebuilt = false
    if (!dryRun && result.cellsChanged > 0) {
      try {
        const games = await fetchAllPickSourceGames(supabase)
        await rebuildTeamPicksCache(supabase, games)
        cacheRebuilt = true
        invalidateAssignmentHistory()
      } catch (e) {
        console.error('[integrity] picks cache rebuild failed after repair:', e)
      }
    }

    // One provenance row per season, so the history says what was wrong with
    // that season specifically rather than burying it in a single total. The
    // batch_id ties them together as one run.
    if (!dryRun && result.cellsChanged > 0) {
      const batchId = `team-label-repair-${new Date().toISOString().replace(/[:.]/g, '-')}`
      const touched = result.seasons.filter(s => s.rowsChanged > 0)
      const rows = touched.map(season => ({
        batch_id: batchId,
        category: 'repair-team-labels',
        entity: 'games',
        season_range: String(season.season),
        description: `Season ${season.season}: ${season.problem}`,
        transformation_rule:
          'games.player_N_team := player_match_participation.team, matched on (match_key, player_name). '
          + 'games.home_team / away_team := the short codes for that match, taken from the last two match_key '
          + 'segments when they agree with the roster, otherwise from the long names in those columns resolved '
          + 'against codes learned from matches that do agree. Only matches with exactly two rostered teams are '
          + 'touched; cells with no roster row are left as imported.',
        reason:
          'games.player_N_team was imported inverted for whole seasons (home players labelled with the away code '
          + 'and vice versa), and early seasons stored long team names in home_team / away_team where every other '
          + 'season stores the short code. Both break anything that compares the two, including the top-picks '
          + 'cache. Rebuilt from the league lineups in player_match_participation; the unedited import remains in '
          + 'mnp_reference_games.',
        source: 'player_match_participation',
        rows_affected: season.rowsChanged,
        details: {
          season: season.season,
          games: season.games,
          labelsWrong: season.labelsWrong,
          teamColumnsWrong: season.teamColumnsWrong,
          uncovered: season.uncovered,
          resolvedByName: season.resolvedByName,
          exceptions: season.exceptions,
          nonLeague: season.nonLeague,
          appliedBy: actor,
          topPicksCacheRebuilt: cacheRebuilt,
        },
      }))
      const { error: provenanceError } = await supabase.from('data_provenance').insert(rows)
      if (provenanceError) {
        // The edit is only legitimate if it is recorded; say so loudly.
        console.error('[integrity] provenance insert failed:', provenanceError)
        return NextResponse.json({ error: 'Changes applied but the provenance record failed to save', result }, { status: 500 })
      }
    }

    return NextResponse.json({ success: true, result, cacheRebuilt })
  } catch (error) {
    console.error('[integrity] repair failed:', error)
    return NextResponse.json({ error: 'Repair failed' }, { status: 500 })
  }
}

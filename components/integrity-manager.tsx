'use client'

import { useState, useEffect } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Loader2, RefreshCw, CheckCircle2, AlertTriangle } from 'lucide-react'
import { AlexLoader } from '@/components/alex-loader'
import { authFetch } from '@/lib/auth-fetch'

interface IntegrityReport {
  ran_at: string
  scope: string
  healed_names: number
  healed_keys: number
  healed_sublinks: number
  missing_total: number
  orphan_total: number
  duplicate_total: number
  ok: boolean
  gameless_total?: number
  seasons: {
    season: number
    source?: 'archive' | 'reference' | 'none'
    dbCount: number
    refCount?: number
    missing: string[]
    orphan: string[]
    gameless?: string[]
    unverified?: boolean
  }[]
  missing: { season: number; match_key: string }[]
  orphan: { season: number; match_key: string }[]
  duplicates: { match_key: string; round_number: number; game_number: number; count: number }[]
  triggered_by: string | null
}

interface TeamLabelSeason {
  season: number
  games: number
  labelsWrong: number
  teamColumnsWrong: number
  uncovered: number
  resolvedByName: number
  exceptions: number
  nonLeague: number
  rowsChanged: number
  problem: string
}

interface TeamLabelResult {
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

interface RosterSideSeason {
  season: number
  checked: number
  wrong: number
  uncorroborated: number
  rowsChanged: number
  problem: string
}

interface RosterSideResult {
  seasons: RosterSideSeason[]
  checkedTotal: number
  wrongTotal: number
  uncorroboratedTotal: number
  unusableGames: number
  rowsChanged: number
  dryRun: boolean
}

interface ProvenanceEntry {
  batch_id: string
  applied_at: string
  category: string
  entity: string
  season_range: string | null
  description: string | null
  reason: string | null
  source: string | null
  rows_affected: number | null
}

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function IntegrityManager({ open, onOpenChange }: Props) {
  const [report, setReport] = useState<IntegrityReport | null>(null)
  const [loading, setLoading] = useState(false)
  const [running, setRunning] = useState<'current' | 'full' | null>(null)
  const [neverRun, setNeverRun] = useState(false)
  const [provenance, setProvenance] = useState<ProvenanceEntry[]>([])
  const [teamLabels, setTeamLabels] = useState<TeamLabelResult | null>(null)
  const [checkingLabels, setCheckingLabels] = useState(false)
  const [repairBusy, setRepairBusy] = useState(false)
  const [rosterSides, setRosterSides] = useState<RosterSideResult | null>(null)
  const [checkingRoster, setCheckingRoster] = useState(false)
  const [rosterBusy, setRosterBusy] = useState(false)
  const [rosterNote, setRosterNote] = useState<string | null>(null)
  const [repairNote, setRepairNote] = useState<string | null>(null)

  useEffect(() => {
    if (open) loadReport()
  }, [open])

  const loadReport = async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/integrity-check?read=true')
      const data = await res.json()
      setReport(data.report || null)
      setProvenance(data.provenance || [])
      setNeverRun(!data.report)
    } catch (e) {
      console.error('Error loading integrity report:', e)
    } finally {
      setLoading(false)
    }
  }

  const runCheck = async (scope: 'current' | 'full') => {
    setRunning(scope)
    try {
      const res = await authFetch(`/api/integrity-check?scope=${scope}`)
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        alert(`Error: ${err.error || res.statusText}`)
        return
      }
      const data = await res.json()
      setReport(data.report || null)
      setNeverRun(false)
    } catch (e) {
      console.error('Integrity check failed:', e)
      alert('Integrity check failed. Check console.')
    } finally {
      setRunning(null)
    }
  }

  const runTeamLabelCheck = async () => {
    setCheckingLabels(true)
    setRepairNote(null)
    try {
      const res = await authFetch('/api/integrity-check?teamLabels=true')
      const data = await res.json()
      if (!res.ok) {
        alert(`Error: ${data.error || res.statusText}`)
        return
      }
      setTeamLabels(data.teamLabels || null)
    } catch (e) {
      console.error('Team label check failed:', e)
      alert('Team label check failed. Check console.')
    } finally {
      setCheckingLabels(false)
    }
  }

  const runRosterCheck = async () => {
    setCheckingRoster(true)
    setRosterNote(null)
    try {
      const res = await authFetch('/api/integrity-check?rosterSides=true')
      const data = await res.json()
      if (!res.ok) {
        alert(`Error: ${data.error || res.statusText}`)
        return
      }
      setRosterSides(data.rosterSides || null)
    } catch (e) {
      console.error('Roster-side check failed:', e)
      alert('Roster-side check failed. Check console.')
    } finally {
      setCheckingRoster(false)
    }
  }

  const runRosterRepair = async (dryRun: boolean) => {
    setRosterBusy(true)
    setRosterNote(null)
    try {
      const res = await authFetch('/api/integrity-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'fix-roster-sides', dryRun }),
      })
      const data = await res.json()
      if (!res.ok) {
        setRosterNote(data.error || res.statusText)
        return
      }
      const r = data.result as RosterSideResult
      setRosterNote(
        `${dryRun ? 'Dry run' : 'Applied'}: ${r.wrongTotal} roster rows`
        + (r.uncorroboratedTotal ? `, ${r.uncorroboratedTotal} left alone as uncorroborated` : '')
        + (dryRun
          ? '. Nothing written.'
          : `. ${data.labelCellsRewritten} team-label cells in games updated to match`
            + `${data.cacheRebuilt ? ', picks cache rebuilt' : ''}. Recorded in the change history below.`)
      )
      setRosterSides(r)
      if (!dryRun) {
        await loadReport()
        await runRosterCheck()
      }
    } catch (e) {
      console.error('Roster-side repair failed:', e)
      setRosterNote('Roster-side repair failed. Check console.')
    } finally {
      setRosterBusy(false)
    }
  }

  const runRepair = async (dryRun: boolean) => {
    setRepairBusy(true)
    setRepairNote(null)
    try {
      const res = await authFetch('/api/integrity-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'fix-team-labels', dryRun }),
      })
      const data = await res.json()
      if (!res.ok) {
        setRepairNote(data.error || res.statusText)
        return
      }
      const r = data.result as TeamLabelResult
      const seasons = r.seasons.filter((season) => season.labelsWrong || season.teamColumnsWrong).length
      setRepairNote(
        `${dryRun ? 'Dry run' : 'Applied'}: ${r.cellsChanged.toLocaleString()} cells across `
        + `${r.rowsChanged.toLocaleString()} games in ${seasons} seasons`
        + (r.uncoveredTotal ? `. ${r.uncoveredTotal.toLocaleString()} cells left alone (no roster row)` : '')
        + (r.nonLeagueTotal ? `. ${r.nonLeagueTotal} left alone (not a two-team fixture)` : '')
        + (r.exceptionsTotal ? `. ${r.exceptionsTotal} could not be resolved` : '')
        + (dryRun ? '. Nothing written.' : '. Recorded in the change history below.')
      )
      setTeamLabels(r)
      if (!dryRun) {
        await loadReport()
        await runTeamLabelCheck()
      }
    } catch (e) {
      console.error('Repair failed:', e)
      setRepairNote('Repair failed. Check console.')
    } finally {
      setRepairBusy(false)
    }
  }

  const stat = (label: string, value: number, bad?: boolean) => (
    <div className={`rounded-lg border p-3 ${bad && value > 0 ? 'bg-red-500/10' : 'bg-muted/40'}`}>
      <div className={`text-2xl font-bold ${bad && value > 0 ? 'text-red-600' : ''}`}>{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
    </div>
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Data Integrity</DialogTitle>
          <DialogDescription>
            Re-applies every recorded edit (name mappings, key merges, sub-links) and reconciles the database against the
            GitHub match archive (seasons 14+) and the historical reference table (seasons 2–12). Runs automatically
            Sunday &amp; Tuesday mornings; you can also run it now.
          </DialogDescription>
        </DialogHeader>

        <div className="flex gap-2">
          <Button onClick={() => runCheck('current')} disabled={!!running} variant="outline" size="sm">
            {running === 'current' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
            Run current season
          </Button>
          <Button onClick={() => runCheck('full')} disabled={!!running} size="sm" className="bg-green-600 hover:bg-green-700">
            {running === 'full' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
            Run full check
          </Button>
          {running === 'full' && <span className="text-xs text-muted-foreground self-center">Full check scans every season against GitHub — this can take a minute…</span>}
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-10"><AlexLoader /></div>
        ) : neverRun ? (
          <div className="border rounded-lg p-4 text-sm text-muted-foreground">No integrity check has run yet. Click “Run full check”.</div>
        ) : report ? (
          <div className="space-y-4">
            <div className={`flex items-center gap-2 rounded-lg p-3 ${report.ok ? 'bg-green-500/10' : 'bg-red-500/10'}`}>
              {report.ok ? <CheckCircle2 className="h-5 w-5 text-green-600" /> : <AlertTriangle className="h-5 w-5 text-red-600" />}
              <div className="text-sm">
                <div className="font-medium">{report.ok ? 'Database matches the archive + edit history.' : 'Discrepancies found — see below.'}</div>
                <div className="text-xs text-muted-foreground">
                  Last run {new Date(report.ran_at).toLocaleString()} · {report.scope} · {report.triggered_by || 'cron'}
                </div>
              </div>
            </div>

            <div>
              <h4 className="text-sm font-medium mb-1">Edits re-applied (drift healed this run)</h4>
              <div className="grid grid-cols-3 gap-2">
                {stat('name rows', report.healed_names)}
                {stat('key rows', report.healed_keys)}
                {stat('sub-link rows', report.healed_sublinks)}
              </div>
            </div>

            {(() => {
              const gamelessTotal = report.gameless_total ?? report.seasons.reduce((n, s) => n + (s.gameless?.length || 0), 0)
              const unverified = report.seasons.filter((s) => s.unverified).map((s) => s.season)
              return (
                <>
                  <div>
                    <h4 className="text-sm font-medium mb-1">Match coverage</h4>
                    <div className="grid grid-cols-4 gap-2">
                      {stat('missing', report.missing_total, true)}
                      {stat('orphan', report.orphan_total, true)}
                      {stat('duplicate games', report.duplicate_total, true)}
                      {stat('gameless', gamelessTotal)}
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">
                      Missing/orphan/duplicates are problems. “Gameless” = forfeits/byes recorded with no games (fine).
                      {unverified.length > 0 && ` Seasons with no reference source (unverified): ${unverified.join(', ')}.`}
                    </p>
                  </div>

                  {/* Per-season source + counts */}
                  <div>
                    <h4 className="text-sm font-medium mb-1">By season</h4>
                    <ScrollArea className="max-h-[180px] border rounded-lg">
                      <div className="p-2 space-y-0.5 text-xs">
                        {report.seasons.slice().sort((a, b) => a.season - b.season).map((s) => {
                          const bad = s.missing.length > 0 || s.orphan.length > 0
                          return (
                            <div key={s.season} className="flex items-center justify-between gap-2 px-1">
                              <span className="font-medium">S{s.season}</span>
                              <span className="text-muted-foreground">{s.source ?? '—'}</span>
                              <span className="flex-1 text-right">
                                {s.dbCount}/{s.refCount ?? 0} matches
                                {bad && <span className="text-red-600"> · {s.missing.length} missing · {s.orphan.length} orphan</span>}
                                {s.unverified && <span className="text-amber-600"> · unverified</span>}
                                {(s.gameless?.length || 0) > 0 && <span className="text-muted-foreground"> · {s.gameless!.length} gameless</span>}
                              </span>
                            </div>
                          )
                        })}
                      </div>
                    </ScrollArea>
                  </div>

                  {report.missing_total > 0 && (
                    <Detail title="Missing (in source, not in DB)" items={report.missing.map((m) => `S${m.season} · ${m.match_key}`)} />
                  )}
                  {report.orphan_total > 0 && (
                    <Detail title="Orphan (in DB, not in source)" items={report.orphan.map((o) => `S${o.season} · ${o.match_key}`)} />
                  )}
                  {report.duplicate_total > 0 && (
                    <Detail title="Duplicate games" items={report.duplicates.map((d) => `${d.match_key} r${d.round_number} g${d.game_number} ×${d.count}`)} />
                  )}
                </>
              )
            })()}
          </div>
        ) : null}

        {/* Team labels: games.player_N_team and home/away vs the match roster */}
        <div className="mt-6 border-t pt-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold">Team labels</h3>
              <p className="text-xs text-muted-foreground">
                games.player_N_team and games.home_team / away_team against
                player_match_participation, which is the league&apos;s own record of who played for
                whom. The unedited import stays in mnp_reference_games.
              </p>
            </div>
            <Button onClick={runTeamLabelCheck} disabled={checkingLabels} variant="outline" size="sm">
              {checkingLabels ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              <span className="ml-2">Check</span>
            </Button>
          </div>

          {teamLabels && (
            <>
              <div className="grid grid-cols-4 gap-2">
                {stat('Wrong player labels', teamLabels.labelsWrongTotal, true)}
                {stat('Wrong home/away', teamLabels.teamColumnsWrongTotal, true)}
                {stat('No roster row', teamLabels.uncoveredTotal)}
                {stat('Unresolved', teamLabels.exceptionsTotal, true)}
              </div>

              <ScrollArea className="max-h-[260px] border rounded-lg">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-background">
                    <tr className="border-b">
                      <th className="text-left p-2">Season</th>
                      <th className="text-right p-2">Games</th>
                      <th className="text-right p-2">Player labels</th>
                      <th className="text-right p-2">Home/away</th>
                      <th className="text-left p-2">What needed fixing</th>
                    </tr>
                  </thead>
                  <tbody>
                    {teamLabels.seasons.map((row) => {
                      const broken = row.labelsWrong + row.teamColumnsWrong
                      return (
                        <tr key={row.season} className={`border-b ${broken > 0 ? 'bg-red-500/5' : ''}`}>
                          <td className="p-2 font-medium align-top">S{row.season}</td>
                          <td className="p-2 text-right align-top">{row.games.toLocaleString()}</td>
                          <td className="p-2 text-right align-top">{row.labelsWrong ? row.labelsWrong.toLocaleString() : ''}</td>
                          <td className="p-2 text-right align-top">{row.teamColumnsWrong ? row.teamColumnsWrong.toLocaleString() : ''}</td>
                          <td className="p-2 text-muted-foreground">{row.problem}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </ScrollArea>

              <div className="rounded-lg border p-3 space-y-2">
                <div className="text-sm font-medium">Repair every season</div>
                <p className="text-xs text-muted-foreground">
                  Rewrites player_N_team from the match roster and home_team / away_team to the short
                  team codes, in one pass, for every season at once. Both columns have to move
                  together because the top-picks cache decides which side picked a machine by
                  comparing them. Only matches with exactly two rostered teams are touched; cells
                  with no roster row are left as imported. Applying also rebuilds the top-picks cache
                  and writes one change-history entry per season.
                </p>
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="outline" disabled={repairBusy} onClick={() => runRepair(true)}>
                    {repairBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                    <span className={repairBusy ? 'ml-2' : ''}>Dry run</span>
                  </Button>
                  <Button size="sm" className="bg-red-600 hover:bg-red-700"
                    disabled={repairBusy} onClick={() => runRepair(false)}>
                    Repair all
                  </Button>
                </div>
                {repairNote && <p className="text-xs font-medium">{repairNote}</p>}
              </div>
            </>
          )}
        </div>

        {/* Roster sides: which team a player actually played for in a match */}
        <div className="mt-6 border-t pt-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold">Roster sides</h3>
              <p className="text-xs text-muted-foreground">
                player_match_participation against the slot the player sat in in mnp_reference_games.
                Catches players attributed to their opponent, which makes them look like they played
                for a team they were never on. Runs upstream of the team labels below.
              </p>
            </div>
            <Button onClick={runRosterCheck} disabled={checkingRoster} variant="outline" size="sm">
              {checkingRoster ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              <span className="ml-2">Check</span>
            </Button>
          </div>

          {rosterSides && (
            <>
              <div className="grid grid-cols-3 gap-2">
                {stat('Rows checked', rosterSides.checkedTotal)}
                {stat('Wrong side', rosterSides.wrongTotal, true)}
                {stat('Uncorroborated', rosterSides.uncorroboratedTotal)}
              </div>

              {rosterSides.seasons.some((row) => row.wrong || row.uncorroborated) ? (
                <ScrollArea className="max-h-[200px] border rounded-lg">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-background">
                      <tr className="border-b">
                        <th className="text-left p-2">Season</th>
                        <th className="text-right p-2">Wrong side</th>
                        <th className="text-left p-2">What needed fixing</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rosterSides.seasons.filter((row) => row.wrong || row.uncorroborated).map((row) => (
                        <tr key={row.season} className={`border-b ${row.wrong > 0 ? 'bg-red-500/5' : ''}`}>
                          <td className="p-2 font-medium align-top">S{row.season}</td>
                          <td className="p-2 text-right align-top">{row.wrong || ''}</td>
                          <td className="p-2 text-muted-foreground">{row.problem}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ScrollArea>
              ) : (
                <p className="text-xs text-muted-foreground">Every checked row is on the right side.</p>
              )}

              <div className="rounded-lg border p-3 space-y-2">
                <div className="text-sm font-medium">Repair roster sides</div>
                <p className="text-xs text-muted-foreground">
                  Rewrites the team on those roster rows, then carries the change into
                  games.player_N_team and rebuilds the top-picks cache, since both are derived from
                  it. Substitutes are skipped, because a sub legitimately plays for a team they are
                  not on, and a disagreement the player&apos;s own season does not corroborate is
                  reported rather than changed. Writes one change-history entry per season.
                </p>
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="outline" disabled={rosterBusy} onClick={() => runRosterRepair(true)}>
                    {rosterBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                    <span className={rosterBusy ? 'ml-2' : ''}>Dry run</span>
                  </Button>
                  <Button size="sm" className="bg-red-600 hover:bg-red-700"
                    disabled={rosterBusy} onClick={() => runRosterRepair(false)}>
                    Repair sides
                  </Button>
                </div>
                {rosterNote && <p className="text-xs font-medium">{rosterNote}</p>}
              </div>
            </>
          )}
        </div>

        {/* Every tracked edit, newest first */}
        <div className="mt-6 border-t pt-4 space-y-2">
          <h3 className="text-sm font-semibold">Change history</h3>
          <p className="text-xs text-muted-foreground">
            Every recorded edit to the data, with its reason and source.
          </p>
          {provenance.length === 0 ? (
            <p className="text-xs text-muted-foreground">Nothing recorded yet.</p>
          ) : (
            <ScrollArea className="max-h-[240px] border rounded-lg">
              <div className="divide-y">
                {provenance.map((entry) => (
                  <div key={entry.batch_id} className="p-2 text-xs space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{entry.category}</span>
                      <span className="text-muted-foreground">
                        {new Date(entry.applied_at).toLocaleString()}
                      </span>
                    </div>
                    <div className="text-muted-foreground">
                      {entry.entity}
                      {entry.season_range ? ` · seasons ${entry.season_range}` : ''}
                      {entry.rows_affected != null ? ` · ${entry.rows_affected} rows` : ''}
                      {entry.source ? ` · from ${entry.source}` : ''}
                    </div>
                    {entry.description && <div>{entry.description}</div>}
                    {entry.reason && <div className="italic">Why: {entry.reason}</div>}
                  </div>
                ))}
              </div>
            </ScrollArea>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function Detail({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <h4 className="text-sm font-medium mb-1">{title} ({items.length})</h4>
      <ScrollArea className="max-h-[160px] border rounded-lg">
        <div className="p-2 space-y-0.5 font-mono text-xs">
          {items.map((it, i) => <div key={i}>{it}</div>)}
        </div>
      </ScrollArea>
    </div>
  )
}

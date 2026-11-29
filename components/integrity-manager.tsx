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
  checked: number
  agree: number
  swapped: number
  other: number
  uncovered: number
}

interface TeamLabelResult {
  seasons: TeamLabelSeason[]
  checkedTotal: number
  swappedTotal: number
  otherTotal: number
  uncoveredTotal: number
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
  const [repairSeason, setRepairSeason] = useState<number | null>(null)
  const [repairReason, setRepairReason] = useState('')
  const [repairBusy, setRepairBusy] = useState(false)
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

  const runRepair = async (dryRun: boolean) => {
    if (repairSeason == null) return
    setRepairBusy(true)
    setRepairNote(null)
    try {
      const res = await authFetch('/api/integrity-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'fix-team-labels', seasons: [repairSeason], reason: repairReason, dryRun }),
      })
      const data = await res.json()
      if (!res.ok) {
        setRepairNote(data.error || res.statusText)
        return
      }
      const r = data.result
      setRepairNote(
        `${dryRun ? 'Dry run' : 'Applied'}: ${r.cellsChanged} cells across ${r.rowsChanged} games in season ${repairSeason}`
        + (r.skippedUncovered ? `, ${r.skippedUncovered} left alone (no roster row)` : '')
        + (dryRun ? '. Nothing written.' : '. Recorded in the change history below.')
      )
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

        {/* Team labels: games.player_N_team vs the match roster */}
        <div className="mt-6 border-t pt-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold">Team labels</h3>
              <p className="text-xs text-muted-foreground">
                games.player_N_team against player_match_participation, which is authoritative.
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
                {stat('Checked', teamLabels.checkedTotal)}
                {stat('Swapped', teamLabels.swappedTotal, true)}
                {stat('Unmatched', teamLabels.otherTotal, true)}
                {stat('No roster row', teamLabels.uncoveredTotal)}
              </div>

              <ScrollArea className="max-h-[200px] border rounded-lg">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-background">
                    <tr className="border-b">
                      <th className="text-left p-2">Season</th>
                      <th className="text-right p-2">Checked</th>
                      <th className="text-right p-2">Correct</th>
                      <th className="text-right p-2">Swapped</th>
                      <th className="text-right p-2">Unmatched</th>
                      <th className="text-right p-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {teamLabels.seasons.map((row) => {
                      const broken = row.swapped + row.other
                      return (
                        <tr key={row.season} className={`border-b ${broken > 0 ? 'bg-red-500/5' : ''}`}>
                          <td className="p-2 font-medium">S{row.season}</td>
                          <td className="p-2 text-right">{row.checked}</td>
                          <td className="p-2 text-right">{row.agree}</td>
                          <td className="p-2 text-right">{row.swapped || ''}</td>
                          <td className="p-2 text-right">{row.other || ''}</td>
                          <td className="p-2 text-right">
                            {broken > 0 && (
                              <Button size="sm" variant={repairSeason === row.season ? 'default' : 'ghost'}
                                onClick={() => { setRepairSeason(row.season); setRepairNote(null) }}>
                                Select
                              </Button>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </ScrollArea>

              {repairSeason != null && (
                <div className="rounded-lg border p-3 space-y-2">
                  <div className="text-sm font-medium">Repair season {repairSeason}</div>
                  <p className="text-xs text-muted-foreground">
                    Rewrites player_N_team from the match roster. Cells with no roster row are left
                    alone. Applying also rebuilds the top-picks cache, which attributes picks by this
                    field. One season at a time, so each run stays in budget and gets its own record.
                  </p>
                  <textarea
                    className="w-full rounded-md border bg-background p-2 text-sm"
                    rows={2}
                    placeholder="Why is this change being made? (required, recorded permanently)"
                    value={repairReason}
                    onChange={(e) => setRepairReason(e.target.value)}
                  />
                  <div className="flex items-center gap-2">
                    <Button size="sm" variant="outline" disabled={repairBusy} onClick={() => runRepair(true)}>
                      {repairBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                      <span className={repairBusy ? 'ml-2' : ''}>Dry run</span>
                    </Button>
                    <Button size="sm" className="bg-red-600 hover:bg-red-700"
                      disabled={repairBusy || repairReason.trim().length < 10}
                      onClick={() => runRepair(false)}>
                      Apply
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => { setRepairSeason(null); setRepairNote(null) }}>
                      Cancel
                    </Button>
                  </div>
                  {repairReason.trim().length < 10 && (
                    <p className="text-xs text-muted-foreground">A reason of at least 10 characters is required to apply.</p>
                  )}
                  {repairNote && <p className="text-xs font-medium">{repairNote}</p>}
                </div>
              )}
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

// Which averaging method should the stats use?
//
// avgMethod ('mean' | 'median' | 'trimmed') and trimPct feed getBlendedStats,
// so they change the player x machine stats themselves rather than how those
// stats are weighted. That puts them upstream of everything the weight sweep
// touches, and it means each option needs its own DB fetch -- which is why the
// backtest held them fixed.
//
// Scored the same leak-free way as backtest.mjs: head-to-head singles on a
// held-out season, with that season's stats built strictly from earlier ones.
//
// Each method is reported twice: at the current default weights, and at the
// best weights for that method. The second column matters because the shipped
// weights were themselves fitted under 'mean', so judging the others at those
// weights would hand 'mean' a home advantage.
//
// Usage:
//   node --import ./scripts/strategy/lib/register-alias.mjs \
//        scripts/strategy/avg-method.mjs [--seasons 21,22,23,24] [--samples 300]

import { calculatePerformanceScore } from '../../lib/strategy/calculator.ts'
import { loadBundle } from './lib/pipeline.mjs'

const argv = process.argv.slice(2)
const arg = (name, fallback) => {
  const index = argv.indexOf(`--${name}`)
  return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback
}
const SEASONS = (arg('seasons', '21,22,23,24')).split(',').map(Number)
const SAMPLES = Number(arg('samples', 300))
const TRAIN_START = Number(arg('train-start', 13))
const DEFAULTS = { winRate: 0.17, recentForm: 0.09, venueAdjustedAvg: 0.46, confidence: 0.28 }

const OPTIONS = [
  { label: 'mean', avgMethod: 'mean', trimPct: 0.1 },
  { label: 'median', avgMethod: 'median', trimPct: 0.1 },
  { label: 'trimmed 5%', avgMethod: 'trimmed', trimPct: 0.05 },
  { label: 'trimmed 10%', avgMethod: 'trimmed', trimPct: 0.1 },
  { label: 'trimmed 20%', avgMethod: 'trimmed', trimPct: 0.2 },
]

const PRIMES = [2, 3, 5]
const halton = (index, base) => {
  let result = 0, f = 1 / base, i = index
  while (i > 0) { result += f * (i % base); i = Math.floor(i / base); f /= base }
  return result
}
function weightSamples(count) {
  const out = [DEFAULTS]
  for (let index = 0; index < count; index += 1) {
    const [a, b, c] = PRIMES.map((base) => halton(index + 1, base)).sort((x, y) => x - y)
    out.push({ winRate: a, recentForm: b - a, venueAdjustedAvg: c - b, confidence: 1 - c })
  }
  return out
}

const { createClient } = await import('@supabase/supabase-js')
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)

const gamesBySeason = new Map()
async function seasonGames(season) {
  if (gamesBySeason.has(season)) return gamesBySeason.get(season)
  const rows = []
  for (let page = 0; page < 20; page += 1) {
    const { data, error } = await sb.from('games')
      .select('id,player_1_name,player_2_name,player_3_name,player_1_score,player_2_score,machine')
      .eq('season', season).order('id', { ascending: true })
      .range(page * 1000, page * 1000 + 999)
    if (error) throw new Error(error.message)
    if (!data?.length) break
    rows.push(...data)
    if (data.length < 1000) break
  }
  const games = rows.filter((r) => r.player_1_name && r.player_2_name && !r.player_3_name
    && r.player_1_score > 0 && r.player_2_score > 0 && r.machine
    && r.player_1_score !== r.player_2_score)
  gamesBySeason.set(season, games)
  return games
}

const accuracy = (games, stats, weights) => {
  let correct = 0
  for (const game of games) {
    const a = calculatePerformanceScore(stats[game.player_1_name][game.machine], 0, weights)
    const b = calculatePerformanceScore(stats[game.player_2_name][game.machine], 0, weights)
    if (a === b) continue
    if ((a > b) === (game.player_1_score > game.player_2_score)) correct += 1
  }
  return correct / games.length
}

const candidates = weightSamples(SAMPLES)
const pct = (n) => `${(n * 100).toFixed(1)}%`

console.log(`\nhead-to-head accuracy by averaging method`)
console.log(`seasons ${SEASONS.join(', ')} | stats from ${TRAIN_START}..(season-1) | ${candidates.length} weight samples\n`)
console.log('method         ' + SEASONS.map((s) => `s${s}`.padStart(8)).join('') + '    mean   best-weights   callable')

const results = []
for (const option of OPTIONS) {
  const perSeason = []
  const bestPerSeason = []
  let callable = 0
  let total = 0
  for (const season of SEASONS) {
    const games = await seasonGames(season)
    const players = [...new Set(games.flatMap((g) => [g.player_1_name, g.player_2_name]))]
    const machines = [...new Set(games.map((g) => g.machine))]
    const bundle = await loadBundle({
      players, machines, seasonStart: TRAIN_START, seasonEnd: season - 1, venue: undefined,
      avgMethod: option.avgMethod, trimPct: option.trimPct,
    })
    const scored = games.filter((g) => bundle.stats[g.player_1_name]?.[g.machine]?.games_played
      && bundle.stats[g.player_2_name]?.[g.machine]?.games_played)
    callable += scored.length
    total += games.length
    perSeason.push(accuracy(scored, bundle.stats, DEFAULTS))
    bestPerSeason.push(Math.max(...candidates.map((w) => accuracy(scored, bundle.stats, w))))
  }
  const mean = perSeason.reduce((a, b) => a + b, 0) / perSeason.length
  const bestMean = bestPerSeason.reduce((a, b) => a + b, 0) / bestPerSeason.length
  results.push({ ...option, perSeason, mean, bestMean, callable, total })
  console.log(option.label.padEnd(15)
    + perSeason.map((v) => pct(v).padStart(8)).join('')
    + `  ${pct(mean).padStart(6)}  ${pct(bestMean).padStart(13)}  ${String(callable).padStart(9)}`)
}

const byMean = [...results].sort((a, b) => b.mean - a.mean)
const byBest = [...results].sort((a, b) => b.bestMean - a.bestMean)
const spread = byMean[0].mean - byMean[byMean.length - 1].mean
console.log(`\nbest at current weights : ${byMean[0].label} (${pct(byMean[0].mean)})`)
console.log(`best at its own weights : ${byBest[0].label} (${pct(byBest[0].bestMean)})`)
console.log(`spread across methods   : ${pct(spread)}`)
console.log(spread < 0.01
  ? '-> under 1 point; the choice does not matter and the current default is fine.'
  : '-> worth switching the default, and worth re-fitting the score weights under it.')
console.log()

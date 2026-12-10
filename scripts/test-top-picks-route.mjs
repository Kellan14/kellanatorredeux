// node --import ./scripts/strategy/lib/register-alias.mjs scripts/test-top-picks-route.mjs
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { venuesMatch, getVenueVariations } from '../lib/venue-mappings.ts'
register('data:text/javascript,'+encodeURIComponent("export async function resolve(s,c,n){return n(s==='next/server'?'next/server.js':s,c)}"),import.meta.url)
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://picks-test-db.invalid'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'test-only-key'

assert(venuesMatch('The 4Bs', '4Bs Tavern'))
assert(getVenueVariations('The 4Bs').includes('4Bs'))
assert(getVenueVariations('4Bs').includes('The 4Bs'))
let pages = 0
globalThis.fetch = async input => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
  if (url.hostname === 'picks-test-db.invalid') {
    switch (url.pathname.split('/').at(-1)) {
      case 'teams': return Response.json({ team_key:'NLT', team_name:'Northern Lights' })
      case 'cache_team_pick_builds': return Response.json({ active_generation:'g', refreshed_at:'recent' })
      case 'player_match_participation':
        return Response.json([{ player_name:'Player A', season:24, week:1, is_sub:false }])
      case 'cache_team_pick_games': {
        assert.equal(url.searchParams.get('order'), 'game_id.asc', 'Do not append the nonexistent id column')
        assert.equal(url.searchParams.get('generation'), 'eq.g')
        assert.equal(url.searchParams.get('team_key'), 'eq.NLT')
        pages++
        const row = (game_id, season, machine) => ({generation:'g',team_key:'NLT',game_id,season,machine,player_names:['Player A']})
        const second = url.searchParams.get('offset') === '1000'
        return Response.json(second ? [row(1001,24,'jaws'),row(1002,24,'afm')]
          : Array.from({length:1000},(_,i)=>row(i+1,i===999?24:20,'jaws')))
      }
    }
  }
  assert.equal(url.hostname, 'picks-test-site.invalid')
  if (url.pathname === '/api/venues') return Response.json({ venues:[{ name:'4Bs Tavern', machines:['Jaws'] }] })
  assert.equal(url.pathname, '/api/machine-stats')
  assert.equal(url.searchParams.get('venue'), '4Bs')
  assert.equal(url.searchParams.get('machines'), 'Jaws')
  return Response.json({ stats:[{ machine:'jaws',venueAverage:42, timesPicked:0 }] })
}
const { GET } = await import('../app/api/top-picks/route.ts')
const request = { nextUrl:new URL('https://picks-test-site.invalid/api/top-picks?opponentName=Northern+Lights&venue=4Bs&seasonStart=22&seasonEnd=24') }
request.url = request.nextUrl.toString()
const response = await GET(request)
assert.equal(response.status, 200)
assert.equal(pages, 2)
assert.deepEqual((await response.json()).picks, [{machine:'jaws',venueAverage:42,timesPicked:2}])
console.log('Top Picks route passes neutral venue alias, cache paging, and season/current machine filtering.')

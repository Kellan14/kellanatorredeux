// node --import ./scripts/strategy/lib/register-alias.mjs scripts/test-latest-twc-match-venue.mjs
import assert from 'node:assert/strict'
import { register } from 'node:module'
register('data:text/javascript,'+encodeURIComponent(`
  export async function resolve(s,c,n){
    if(s.endsWith('/venues.json'))return {...await n(s,c),importAttributes:{type:'json'}}
    return n(s==='next/server'?'next/server.js':s,c)
  }
`),import.meta.url)
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fixture-db.invalid'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'test-only-key'
process.env.MNP_DATA_URL = 'https://fixture-archive.invalid'

const RealDate = globalThis.Date
globalThis.Date = class extends RealDate {
  constructor(...args) { super(...(args.length ? args : ['2026-12-10T20:00:00Z'])) }
}
const match = { match_key:'mnp-24-14-TWC-NLT', week:'14', date:'20261214', side:'@', opp:{key:'NLT',name:'Northern Lights'} }
const league = { teams:{ TWC:{ venue:'GPA',schedule:[match] }, NLT:{ venue:'OLF' } } }
let csvReads = 0, csv = '13,20261207,PKT,NLT,OLF\n14,20261214,PKT,CRA,T4B\n14,20261214,TWC,NLT,T4B'
let savedVenue = "Olaf's"
globalThis.fetch = async (input) => {
  const url = new URL(typeof input === 'string'||input instanceof URL ? input : input.url)
  if (url.hostname === 'fixture-db.invalid') {
    assert.equal(url.pathname, '/rest/v1/matches')
    return Response.json(url.searchParams.get('select') === 'season' ? {season:24} : {venue_name:savedVenue,state:'pregame'})
  }
  assert.equal(url.hostname, 'fixture-archive.invalid')
  if (url.pathname.endsWith('/season.json')) return Response.json(league)
  if (url.pathname.endsWith('/venues.json')) return Response.json({T4B:{name:'The 4Bs'},OLF:{name:"Olaf's"},GPA:{name:'Georgetown Pizza and Arcade'}})
  assert.equal(url.pathname, '/season-24/matches.csv')
  csvReads++
  return new Response(csv)
}
const { GET } = await import('../app/api/latest-twc-match/route.ts')
const next = async () => {
  const response = await GET()
  assert.equal(response.status, 200)
  const data = await response.json()
  assert.equal(data.matchKey, match.match_key)
  assert.equal(data.opponent, 'Northern Lights')
  assert.equal(data.isUpcoming, true)
  return data.venue
}
assert.equal(await next(), 'The 4Bs', 'CSV match venue overrides synced/team home guesses')
match.venue = { key: 'GPA' }
assert.equal(await next(), 'Georgetown Pizza and Arcade', 'An explicit schedule venue wins')
assert.equal(csvReads, 1, 'No CSV download when the schedule includes a venue')
match.venue = 'TBD'
assert.equal(await next(), 'The 4Bs', 'Placeholder venue does not override CSV')
csv = '14,20261214,NLT,TWC,OLF'
savedVenue = 'Ice Box'
assert.equal(await next(), 'Icebox', 'Unrelated/reversed row cannot override saved fixture')
savedVenue = null
assert.equal(await next(), null, 'Never guess the opponent home venue')
console.log('Next-match venue: playoff CSV location, schedule precedence, and saved fixture fallback passed.')

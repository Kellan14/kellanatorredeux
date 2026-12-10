// node --experimental-transform-types --import ./scripts/strategy/lib/register-alias.mjs scripts/test-venue-machine-list-refresh.mjs
import assert from 'node:assert/strict'
import { register } from 'node:module'
const invalidations = []
globalThis.inventoryTestInvalidations = invalidations
const cacheMock = 'data:text/javascript,' + encodeURIComponent('export function revalidateTag(tag, options) { globalThis.inventoryTestInvalidations.push([tag, options]) }')
register('data:text/javascript,' + encodeURIComponent(`
  export async function resolve(s,c,n){
    if(s==='next/cache')return {url:${JSON.stringify(cacheMock)},shortCircuit:true}
    if(s.endsWith('.json'))return {...await n(s,c),importAttributes:{type:'json'}}
    return n(s==='next/server'?'next/server.js':s,c)
  }
`),import.meta.url)
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://inventory-test-db.invalid'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'fixture-public-key'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture-service-key'
process.env.MNP_DATA_URL = 'https://inventory-test-archive.invalid'
process.env.ADMIN_EMAILS = 'test@example.invalid'
process.env.ADMIN_USER_IDS = ''

let rows = [{ venue_name:'4Bs Tavern', included:['Godzilla'], excluded:['Indy500'] }]
let reads = 0
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
  if (url.hostname === 'inventory-test-archive.invalid') {
    return Response.json({
      T4B:{key:'T4B',name:'4Bs Tavern',machines:['Indianapolis 500','Jaws']},
      GPA:{key:'GPA',name:'Georgetown Pizza and Arcade',machines:['Jaws']},
    })
  }
  assert.equal(url.hostname, 'inventory-test-db.invalid')
  if (url.pathname === '/auth/v1/user') return Response.json({id:'admin',email:'test@example.invalid'})
  if (url.pathname.endsWith('/machine_aliases')) return Response.json([])
  if (url.pathname.endsWith('/machine_canon')) return Response.json([
    { key:'Indy500', name:'Indianapolis 500', source:'mnp', active:true },
    { key:'Jaws', name:'Jaws', source:'mnp', active:true },
    { key:'Godzilla', name:'Godzilla (Stern)', source:'mnp', active:true },
  ])
  assert.equal(url.pathname, '/rest/v1/venue_machine_lists')
  if (init?.method === 'POST') {
    const row = JSON.parse(init.body)
    assert.equal(row.venue_name,'4Bs')
    rows = [row, ...rows.filter(r => r.venue_name !== row.venue_name)]
    return new Response(null, {status:201})
  }
  assert.equal(init.cache, 'no-store')
  assert.match(url.searchParams.get('order'), /^updated_at.desc/)
  reads++
  return Response.json(rows)
}

const options = await import('../app/api/venue-machine-lists/route.ts')
const venues = await import('../app/api/venues/route.ts')
async function inventory() {
  const response = await venues.GET(new Request('https://inventory-test-site.invalid/api/venues'))
  assert.equal(response.status,200)
  return (await response.json()).venues.find(v => v.key === 'T4B').machines
}
assert.deepEqual(await inventory(), ['Jaws','Godzilla'], 'Legacy alias and canonicalized machine exclusion apply')
assert.equal(reads, 1, 'Read the override table once, not once per venue')
const write = await options.POST(new Request('https://inventory-test-site.invalid/api/venue-machine-lists',{
  method:'POST', headers:{authorization:'Bearer fixture'}, body:JSON.stringify({venueName:'The 4Bs',included:[],excluded:[]}),
}))
assert.equal(write.status,200)
assert.deepEqual(invalidations,[['statistics-results',{expire:0}]])
assert.deepEqual((await write.json()).lists['4bs tavern'], {included:[],excluded:[]})
assert.deepEqual(await inventory(), ['Indy500','Jaws'], 'Next inventory read picks up the reset immediately, without reviving the old alias')
console.log('Venue inventory refresh: save, Statistics cache invalidation, and the next dashboard inventory read passed.')

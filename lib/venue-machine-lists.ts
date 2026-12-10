import { createClient } from '@supabase/supabase-js'
import venueMachineListsFallback from '../venue_machine_lists.json'
import { venueMachineListKey } from './venue-mappings'

export interface VenueMachineList {
  included?: string[]
  excluded?: string[]
}

export type VenueMachineLists = Record<string, VenueMachineList>

export function indexVenueMachineLists(rows: Array<{ venue_name: string } & VenueMachineList>): VenueMachineLists {
  const lists: VenueMachineLists = Object.create(null)
  // Newest row first. An explicit reset (empty arrays) wins over older aliases.
  for (const row of rows) {
    const key = venueMachineListKey(row.venue_name)
    lists[key] ??= { included: row.included ?? [], excluded: row.excluded ?? [] }
  }
  for (const row of rows) lists[row.venue_name.toLowerCase()] = lists[venueMachineListKey(row.venue_name)]
  return lists
}

const fallbackLists = indexVenueMachineLists(Object.entries(venueMachineListsFallback)
  .map(([venue_name, list]) => ({ venue_name, ...list })))

// Read once per inventory response. This is a small table, and a worker-local
// cache cannot be invalidated from Options when a different worker handles the save.
export async function getVenueMachineLists(): Promise<VenueMachineLists> {
  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
    const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
    const supabase = createClient(supabaseUrl, supabaseKey, { global: {
      fetch: (input, init) => fetch(input, { ...init, cache: 'no-store' }),
    } })

    const { data, error } = await supabase
      .from('venue_machine_lists')
      .select('venue_name, included, excluded')
      .order('updated_at', { ascending: false, nullsFirst: false })
      .order('venue_name')

    return error || !data ? fallbackLists : indexVenueMachineLists(data)
  } catch {
    return fallbackLists
  }
}

export function applyVenueMachineList(
  venueName: string,
  baseMachines: string[],
  lists: VenueMachineLists,
  resolveMachine: (machine: string) => string = machine => machine,
): string[] {
  const overrides = lists[venueMachineListKey(venueName)]
  const excluded = new Set((overrides?.excluded ?? []).map(m => resolveMachine(m).toLowerCase()))
  const machines = new Map<string, string>()
  for (const raw of baseMachines) {
    const machine = resolveMachine(raw), key = machine.toLowerCase()
    if (!excluded.has(key) && !machines.has(key)) machines.set(key, machine)
  }
  for (const raw of overrides?.included ?? []) {
    const machine = resolveMachine(raw), key = machine.toLowerCase()
    if (!machines.has(key)) machines.set(key, machine)
  }
  return Array.from(machines.values())
}

/**
 * Applies venue-specific machine list overrides (async, reads from DB)
 */
export async function applyVenueMachineListOverrides(
  venueName: string,
  baseMachines: string[]
): Promise<string[]> {
  return applyVenueMachineList(venueName, baseMachines, await getVenueMachineLists())
}

/**
 * Gets the venue machine list overrides for a specific venue
 */
export async function getVenueMachineListOverrides(venueName: string): Promise<VenueMachineList> {
  const allOverrides = await getVenueMachineLists()
  return allOverrides[venueMachineListKey(venueName)] || { included: [], excluded: [] }
}

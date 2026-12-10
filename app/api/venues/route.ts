export const dynamic = 'force-dynamic';

// API route to serve venue data from mnp-data-archive
import { NextResponse } from 'next/server';
import { fetchMNPData } from '@/lib/fetch-mnp-data';
import { fetchMNPText } from '@/lib/fetch-mnp-text';
import { parseLineupVenueKeys } from '@/lib/player-pops-inventory';
import { supabase, fetchAllRecords } from '@/lib/supabase';
import { standardizeVenueName } from '@/lib/venue-mappings';
import { applyVenueMachineList, getVenueMachineLists } from '@/lib/venue-machine-lists';
import bundledVenues from '@/mnp-data-archive/venues.json';
import { getMachineCanon, resolveWithIndex } from '@/lib/machines-canon';

type ArchiveVenue = { key: string; name: string; machines?: string[]; address?: string; neighborhood?: string }

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const season = searchParams.get('season');
    const lineupSeason = searchParams.get('currentLineupSeason');
    if (lineupSeason !== null && !/^[1-9]\d{0,2}$/.test(lineupSeason)) {
      return NextResponse.json({ error: 'Invalid lineup season' }, { status: 400 })
    }
    const currentVenueKeysPromise = lineupSeason
      ? fetchMNPText(`season-${lineupSeason}/venues.csv`).then(parseLineupVenueKeys)
        .then(keys => keys.length > 0 ? keys : null).catch(() => null)
      : null

    // Local development, venue play, and the picker must not become unusable
    // just because GitHub is unavailable. The repository snapshot is the same
    // shape as the remote archive and is refreshed with the rest of MNP data.
    let venuesObj: Record<string, ArchiveVenue>
    try {
      venuesObj = await fetchMNPData('venues.json') as Record<string, ArchiveVenue>
    } catch (error) {
      console.warn('Remote venues unavailable; using bundled MNP snapshot:', error)
      venuesObj = bundledVenues
    }

    const [machineCanon, lists] = await Promise.all([getMachineCanon().catch(() => null), getVenueMachineLists()])
    // Convert to array and sort by name
    const venueArray = Object.values(venuesObj)
      .filter(v => v.name !== 'No Available Venue') // Filter out NAV
    let venues = venueArray.map(v => ({
      key: v.key,
      name: v.name,
      address: v.address || '',
      neighborhood: v.neighborhood || '',
      machines: applyVenueMachineList(v.name, v.machines || [], lists,
        raw => machineCanon ? resolveWithIndex(machineCanon, raw) ?? raw : raw)
    }))
    venues.sort((a: any, b: any) => a.name.localeCompare(b.name));

    // If season is specified, filter venues to only those with scores in that season
    if (season) {
      const seasonNum = parseInt(season);

      // Query games table to find venues that have games in the specified season
      const gamesData = await fetchAllRecords<{
        venue: string | null;
        season: number;
      }>(
        () => supabase
          .from('games')
          .select('venue, season')
          .eq('season', seasonNum)
      );

      // Get unique venue names from games (standardized to handle variations)
      const activeVenues = new Set<string>();
      if (gamesData && gamesData.length > 0) {
        gamesData.forEach(game => {
          if (game.venue) {
            const standardized = standardizeVenueName(game.venue);
            if (standardized) activeVenues.add(standardized);
          }
        });
      }

      // Filter venues to only those with games in the specified season
      // Standardize both sides to handle "Ice Box" vs "Icebox" etc.
      venues = venues.filter(v => {
        const standardized = standardizeVenueName(v.name);
        return standardized && activeVenues.has(standardized);
      });
    }

    return NextResponse.json({ venues, ...(currentVenueKeysPromise
      ? { currentVenueKeys: await currentVenueKeysPromise } : {}) });
  } catch (error) {
    console.error('Error loading venues data:', error);
    return NextResponse.json(
      { error: 'Failed to load venues data' },
      { status: 500 }
    );
  }
}

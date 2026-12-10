import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { requireAdmin } from '@/lib/auth'
import { revalidateTag } from 'next/cache'
import { getVenueMachineLists } from '@/lib/venue-machine-lists'
import { standardizeVenueName } from '@/lib/venue-mappings'
import { STATISTICS_CACHE_TAG } from '@/lib/statistics-cache'

export const dynamic = 'force-dynamic';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!

export async function GET() {
  return NextResponse.json({ lists: await getVenueMachineLists() })
}

export async function POST(request: Request) {
  try {
    const auth = await requireAdmin(request)
    if (!auth.ok) return auth.response

    const { venueName, included, excluded } = await request.json()

    const canonicalVenue = typeof venueName === 'string' ? standardizeVenueName(venueName.trim()) : null
    if (!canonicalVenue) {
      return NextResponse.json(
        { error: 'Venue name is required' },
        { status: 400 }
      )
    }

    const supabase = createClient(supabaseUrl, supabaseServiceKey)
    // Upsert (insert or update) the venue machine list
    const { error } = await supabase
      .from('venue_machine_lists')
      .upsert({
        venue_name: canonicalVenue,
        included: included || [],
        excluded: excluded || [],
        updated_at: new Date().toISOString()
      }, {
        onConflict: 'venue_name'
      })

    if (error) {
      console.error('Supabase error:', error)
      return NextResponse.json(
        { error: 'Failed to update venue machine lists', details: error.message },
        { status: 500 }
      )
    }

    revalidateTag(STATISTICS_CACHE_TAG, { expire: 0 })
    return NextResponse.json({
      success: true,
      lists: await getVenueMachineLists(),
    })
  } catch (error) {
    console.error('Error updating venue machine lists:', error)
    return NextResponse.json(
      { error: 'Failed to update venue machine lists' },
      { status: 500 }
    )
  }
}

import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import zipcodes from 'zipcodes';
import { haversineMiles, normalizeUsZip } from './geo';
import { mapChiropractorDataFromNormalizedSchema, type Chiropractor, type PatientSearchFilters } from './queries';
import { scoreChiropractors } from './patient-match';
import { PUBLIC_DIRECTORY_LICENSE_STATUS } from './license-visibility';
import { clampSearchRadiusMiles } from './search-radius';

const GEO_CANDIDATE_CAP = 500;
/** Browse mode (no ZIP): allow high limits so the map can show the full directory. */
const BROWSE_FETCH_CAP = 5000;

function directorySelect(includeFoundingMember: boolean): string {
  const profileColumns = includeFoundingMember
    ? 'first_name, last_name, email, avatar_url, founding_member'
    : 'first_name, last_name, email, avatar_url';
  return `
        *,
        profiles!inner(${profileColumns}),
        organizations!inner(name, city, state, zip_code, phone, website, address_line_1, latitude, longitude),
        chiropractor_modalities(modality_id, modalities!inner(name)),
        chiropractor_focus_areas(focus_area_id, focus_areas!inner(name)),
        chiropractor_payment_models(payment_model_id, payment_models!inner(name)),
        chiropractor_philosophies(philosophy_id, philosophies!inner(name))
      `;
}

function isMissingFoundingMemberColumn(error: { code?: string; message?: string } | null): boolean {
  return error?.code === '42703' && /founding_member/i.test(error.message || '');
}

export async function searchChiropractorsWithClient(
  supabase: SupabaseClient,
  filters: PatientSearchFilters,
  limit: number = 20
): Promise<Chiropractor[]> {
  const baseZip = filters.zipCode ? normalizeUsZip(filters.zipCode) : null;
  const radiusMiles = clampSearchRadiusMiles(
    typeof filters.searchRadius === 'number' && !Number.isNaN(filters.searchRadius)
      ? filters.searchRadius
      : 25
  );

  // ZIP: over-fetch for radius filtering. Browse: always load up to BROWSE_FETCH_CAP so scoring/sorting uses the
  // full directory pool; `limit` only trims the returned slice (list vs map can use same response).
  const fetchCap = baseZip ? GEO_CANDIDATE_CAP : BROWSE_FETCH_CAP;

  const fetchDirectory = (includeFoundingMember: boolean) => {
    let query = supabase
      .from('chiropractors')
      .select(directorySelect(includeFoundingMember))
      .eq('license_verification_status', PUBLIC_DIRECTORY_LICENSE_STATUS)
      .order('updated_at', { ascending: false });

    // ZIP search: only practices accepting patients. National browse: every listed DC (network gravity).
    if (baseZip) {
      query = query.eq('accepting_new_patients', true);
    }

    return query.limit(fetchCap);
  };

  let { data, error } = await fetchDirectory(true);
  // Migration 20261031195158 adds this column. Until it is applied, keep the map directory intact.
  if (isMissingFoundingMemberColumn(error)) {
    ({ data, error } = await fetchDirectory(false));
  }

  if (error) {
    console.error('Error searching chiropractors:', error);
    return [];
  }

  let chiropractors = mapChiropractorDataFromNormalizedSchema(data || []);

  if (baseZip) {
    const origin = zipcodes.lookup(baseZip);
    if (origin && origin.latitude != null && origin.longitude != null) {
      chiropractors = chiropractors
        .map((c) => {
          if (
            c.latitude != null &&
            c.longitude != null &&
            Number.isFinite(c.latitude) &&
            Number.isFinite(c.longitude)
          ) {
            const distanceMiles = haversineMiles(
              origin.latitude,
              origin.longitude,
              c.latitude,
              c.longitude,
            );
            return { ...c, distanceMiles };
          }
          const z = normalizeUsZip(c.zipCode);
          if (!z) return { ...c, distanceMiles: Number.POSITIVE_INFINITY };
          const loc = zipcodes.lookup(z);
          if (!loc || loc.latitude == null || loc.longitude == null) {
            return { ...c, distanceMiles: Number.POSITIVE_INFINITY };
          }
          const distanceMiles = haversineMiles(origin.latitude, origin.longitude, loc.latitude, loc.longitude);
          return { ...c, distanceMiles };
        })
        .filter((c) => c.distanceMiles <= radiusMiles);
    } else {
      chiropractors = chiropractors.filter((c) => normalizeUsZip(c.zipCode) === baseZip);
    }
  }

  chiropractors = scoreChiropractors(chiropractors, filters);

  const hasFiniteDistance = chiropractors.some((c) => c.distanceMiles != null && Number.isFinite(c.distanceMiles));

  if (baseZip && hasFiniteDistance) {
    chiropractors.sort((a, b) => {
      const da = a.distanceMiles ?? Number.POSITIVE_INFINITY;
      const db = b.distanceMiles ?? Number.POSITIVE_INFINITY;
      if (da !== db) return da - db;
      return (b.matchScore || 0) - (a.matchScore || 0);
    });
  } else {
    chiropractors.sort((a, b) => (b.matchScore || 0) - (a.matchScore || 0));
  }

  const enriched = chiropractors.slice(0, limit).map((c) => {
    if (
      c.latitude != null &&
      c.longitude != null &&
      Number.isFinite(c.latitude) &&
      Number.isFinite(c.longitude)
    ) {
      return c;
    }
    const z = normalizeUsZip(c.zipCode);
    if (!z) return c;
    const loc = zipcodes.lookup(z);
    if (!loc || loc.latitude == null || loc.longitude == null) return c;
    return { ...c, latitude: loc.latitude, longitude: loc.longitude };
  });

  return enriched;
}

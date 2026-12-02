import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';

import {
  isPendingSignup,
  mapSignupBusinessModelToPaymentModelName,
  type PendingChiroSignup,
  type PendingPatientSignup,
  type PendingSignup,
} from './signup-pending';
import { clampSearchRadiusMiles } from './search-radius';

type AdminClient = SupabaseClient;

function missingColumn(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return error.code === '42703' || /column .* does not exist/i.test(error.message || '');
}

async function upsertJunction(
  admin: AdminClient,
  table: string,
  fk: string,
  refTable: string,
  chiropractorId: string,
  names: string[],
): Promise<void> {
  const unique = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
  if (!unique.length) return;
  const { data: rows, error: refErr } = await admin.from(refTable).select('id,name');
  if (refErr) {
    console.error(`signup pending ${refTable}:`, refErr.message);
    return;
  }
  const ids = unique
    .map((name) => rows?.find((row: { name: string }) => row.name === name)?.id)
    .filter((id): id is string | number => id !== undefined && id !== null);
  if (!ids.length) return;
  const payload = ids.map((id) => ({ chiropractor_id: chiropractorId, [fk]: id }));
  const { error } = await admin.from(table).upsert(payload, {
    onConflict: `chiropractor_id,${fk}`,
    ignoreDuplicates: true,
  });
  if (error) console.error(`signup pending ${table}:`, error.message);
}

async function applyChiropractor(admin: AdminClient, userId: string, pending: PendingChiroSignup): Promise<void> {
  const year = /^\d{4}$/.test(pending.graduationYear) ? Number.parseInt(pending.graduationYear, 10) : null;
  const now = new Date().toISOString();

  await admin
    .from('profiles')
    .upsert(
      {
        id: userId,
        first_name: pending.firstName || null,
        last_name: pending.lastName || null,
        email: pending.email || null,
        role: 'chiropractor',
        updated_at: now,
      },
      { onConflict: 'id' },
    );

  const core = {
    bio: pending.bio || null,
    chiropractic_college: pending.college || null,
    graduation_year: year,
    license_number: pending.licenseNumber || null,
    website_url: pending.website || null,
    instagram_handle: pending.instagram || null,
    accepting_new_patients: true,
    updated_at: now,
  };
  const extras = {
    other_modalities: pending.otherModality || null,
    other_focus_areas: pending.otherFocus || null,
    other_insurances: pending.otherInsurance || null,
    certifications: pending.certifications || null,
  };

  const { data: existing, error: existingErr } = await admin
    .from('chiropractors')
    .select('id, organization_id, license_verification_status')
    .eq('id', userId)
    .maybeSingle();
  if (existingErr) {
    console.error('signup pending chiro read:', existingErr.message);
    return;
  }

  const reviewPatch =
    pending.markReadyForReview &&
    (!existing?.license_verification_status ||
      existing.license_verification_status === 'draft' ||
      existing.license_verification_status === 'pending_review')
      ? {
          license_verification_status: 'pending_review',
          submitted_for_review_at: now,
          onboarding_completed_at: now,
        }
      : {};

  const withExtras = { ...core, ...extras, ...reviewPatch };
  const write = existing
    ? await admin.from('chiropractors').update(withExtras).eq('id', userId)
    : await admin.from('chiropractors').insert({ id: userId, ...withExtras });

  if (write.error && missingColumn(write.error)) {
    const fallback = existing
      ? await admin.from('chiropractors').update({ ...core, ...reviewPatch }).eq('id', userId)
      : await admin.from('chiropractors').insert({ id: userId, ...core, ...reviewPatch });
    if (fallback.error) console.error('signup pending chiro write:', fallback.error.message);
  } else if (write.error) {
    console.error('signup pending chiro write:', write.error.message);
  }

  const payment = mapSignupBusinessModelToPaymentModelName(pending.businessModel);
  await upsertJunction(admin, 'chiropractor_modalities', 'modality_id', 'modalities', userId, pending.modalities);
  await upsertJunction(admin, 'chiropractor_focus_areas', 'focus_area_id', 'focus_areas', userId, pending.focusAreas);
  await upsertJunction(
    admin,
    'chiropractor_payment_models',
    'payment_model_id',
    'payment_models',
    userId,
    payment ? [payment] : [],
  );
  await upsertJunction(admin, 'chiropractor_insurances', 'insurance_id', 'insurances', userId, pending.insurances);

  const hasClinic = [pending.clinicName, pending.address, pending.city, pending.state, pending.zip, pending.phone].some(
    (v) => v.trim(),
  );
  if (!hasClinic) return;

  const orgPatch = {
    name: pending.clinicName || 'My practice',
    address_line_1: pending.address || null,
    city: pending.city || null,
    state: pending.state || null,
    zip_code: pending.zip || null,
    phone: pending.phone || null,
    updated_at: now,
  };

  const orgId = existing?.organization_id as string | null | undefined;
  if (orgId) {
    const { error } = await admin.from('organizations').update(orgPatch).eq('id', orgId);
    if (error) console.error('signup pending org update:', error.message);
    return;
  }

  const { data: inserted, error: insErr } = await admin
    .from('organizations')
    .insert({ ...orgPatch, created_by: userId })
    .select('id')
    .single();
  if (insErr || !inserted?.id) {
    console.error('signup pending org insert:', insErr?.message ?? 'no id');
    return;
  }
  const { error: linkErr } = await admin
    .from('chiropractors')
    .update({ organization_id: inserted.id, updated_at: now })
    .eq('id', userId);
  if (linkErr) console.error('signup pending org link:', linkErr.message);
}

function emptyToNull(value: string): string | null {
  const t = value.trim();
  if (!t || t.toLowerCase() === 'none') return null;
  return t;
}

async function applyPatient(admin: AdminClient, userId: string, pending: PendingPatientSignup): Promise<void> {
  const now = new Date().toISOString();
  await admin.from('profiles').upsert(
    {
      id: userId,
      first_name: pending.firstName || null,
      last_name: pending.lastName || null,
      email: pending.email || null,
      role: 'patient',
      updated_at: now,
    },
    { onConflict: 'id' },
  );

  const payload = {
    id: userId,
    phone: pending.phone || null,
    date_of_birth: pending.dateOfBirth || null,
    emergency_contact: pending.emergencyContact || null,
    emergency_phone: pending.emergencyPhone || null,
    preferred_modalities: pending.preferredModalities,
    focus_areas: pending.focusAreas,
    preferred_business_model: pending.preferredBusinessModel || null,
    insurance_type: emptyToNull(pending.insuranceType),
    budget_range: emptyToNull(pending.budgetRange),
    city: pending.city || null,
    state: pending.state || null,
    preferred_zip_code: pending.zipCode || null,
    search_radius_miles: clampSearchRadiusMiles(pending.searchRadius),
    preferred_days: pending.preferredDays,
    preferred_times: pending.preferredTimes,
    updated_at: now,
  };
  const { error } = await admin.from('patients').upsert(payload, { onConflict: 'id' });
  if (error) console.error('signup pending patient:', error.message);
}

export async function applyPendingSignup(admin: AdminClient, userId: string, pending: PendingSignup): Promise<void> {
  if (pending.kind === 'chiropractor') {
    await applyChiropractor(admin, userId, pending);
    return;
  }
  await applyPatient(admin, userId, pending);
}

/** Copy `pending_signup` off the auth user onto profile tables, then drop it from metadata. */
export async function applyStoredPendingSignup(
  admin: AdminClient,
  userId: string,
): Promise<{ applied: boolean }> {
  const { data, error } = await admin.auth.admin.getUserById(userId);
  if (error || !data.user) {
    console.error('signup pending user:', error?.message ?? 'missing');
    return { applied: false };
  }
  const meta = (data.user.user_metadata ?? {}) as Record<string, unknown>;
  const pending = meta.pending_signup;
  if (!isPendingSignup(pending)) return { applied: false };

  await applyPendingSignup(admin, userId, pending);
  const { error: clearErr } = await admin.auth.admin.updateUserById(userId, {
    user_metadata: { pending_signup: null, signup_commit_token: null },
  });
  if (clearErr) console.error('signup pending clear metadata:', clearErr.message);
  return { applied: true };
}

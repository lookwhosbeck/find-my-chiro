import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveBrowserSession } from './auth-session-client';
import { createSupabaseClient } from './supabase-client';
import { clampSearchRadiusMiles } from './search-radius';
import {
  buildPendingChiroSignup,
  buildPendingPatientSignup,
  mapInsuranceLabelToDb,
  mapSignupBusinessModelToPaymentModelName,
} from './signup-pending';

function normalizePatientInsuranceForDb(raw: string | undefined): string | null {
  const t = raw?.trim();
  if (!t || t.toLowerCase() === 'none') return null;
  return t;
}

function normalizePatientBudgetForDb(raw: string | undefined): string | null {
  const t = raw?.trim();
  if (!t || t.toLowerCase() === 'none') return null;
  return t;
}

/**
 * Inserts junction rows for the new chiropractor (same tables as account Specialties save).
 */
async function insertChiropractorJunctionSelections(
  supabase: SupabaseClient,
  chiropractorId: string,
  data: SignUpData,
): Promise<{ error: Error | null }> {
  const paymentName = mapSignupBusinessModelToPaymentModelName(data.businessModel);
  const paymentNames = paymentName ? [paymentName] : [];

  const insuranceNames = data.insurances.map((label) => mapInsuranceLabelToDb(label));

  const specs: [string, string, string, string[]][] = [
    ['chiropractor_modalities', 'modalities', 'modality_id', data.modalities],
    ['chiropractor_focus_areas', 'focus_areas', 'focus_area_id', data.focusAreas],
    ['chiropractor_payment_models', 'payment_models', 'payment_model_id', paymentNames],
    ['chiropractor_insurances', 'insurances', 'insurance_id', insuranceNames],
  ];

  for (const [table, refTable, fkCol, names] of specs) {
    if (!names.length) continue;
    const { data: rows, error: refErr } = await supabase.from(refTable).select('id,name');
    if (refErr) return { error: new Error(refErr.message) };
    const ids = names
      .map((n) => rows?.find((r: { name: string }) => r.name === n)?.id)
      .filter((id): id is string => Boolean(id));
    if (!ids.length) continue;
    const payload = ids.map((id) => ({ chiropractor_id: chiropractorId, [fkCol]: id }));
    const { error: insErr } = await supabase.from(table).upsert(payload, {
      onConflict: `chiropractor_id,${fkCol}`,
      ignoreDuplicates: true,
    });
    if (insErr) return { error: new Error(insErr.message) };
  }

  return { error: null };
}

function hasSignupClinicLocationData(data: SignUpData): boolean {
  return !!(
    data.clinicName?.trim() ||
    data.address?.trim() ||
    data.city?.trim() ||
    data.state?.trim() ||
    data.zip?.trim() ||
    data.phone?.trim()
  );
}

/**
 * Same pattern as account practice save: insert organization, then link via chiropractors.organization_id.
 * Runs after the chiropractor row exists so RLS and FK behavior match a logged-in save.
 */
async function attachClinicOrganizationFromSignup(
  supabase: SupabaseClient,
  userId: string,
  data: SignUpData,
  accessToken?: string | null,
): Promise<void> {
  if (!hasSignupClinicLocationData(data)) return;

  const orgPayload = {
    name: data.clinicName?.trim() || 'My practice',
    address_line_1: data.address?.trim() || null,
    city: data.city?.trim() || null,
    state: data.state?.trim() || null,
    zip_code: data.zip?.trim() || null,
    phone: data.phone?.trim() || null,
    created_by: userId,
  };

  const { data: insertedRows, error: orgErr } = await supabase
    .from('organizations')
    .insert(orgPayload)
    .select('id');

  if (orgErr) {
    console.error('Organization creation during signup:', orgErr);
    return;
  }

  const newId = insertedRows?.[0]?.id as string | undefined;
  if (!newId) {
    console.error(
      'Organization insert returned no row id — check RLS policies allow SELECT on new organization rows after INSERT.',
    );
    return;
  }

  const { error: linkErr } = await supabase
    .from('chiropractors')
    .update({ organization_id: newId, updated_at: new Date().toISOString() })
    .eq('id', userId);

  if (linkErr) {
    console.error('Could not link clinic organization to chiropractor:', linkErr);
    return;
  }

  if (accessToken?.trim() && newId) {
    void requestOrganizationGeocode(accessToken.trim(), newId);
  }
}

async function requestOrganizationGeocode(accessToken: string, organizationId: string): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    await fetch('/api/organizations/geocode', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ organizationId }),
    });
  } catch {
    /* non-blocking */
  }
}

async function tryAttachClinicViaApi(accessToken: string, data: SignUpData): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  try {
    const res = await fetch('/api/signup/attach-chiropractor-clinic', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        clinicName: data.clinicName,
        address: data.address,
        city: data.city,
        state: data.state,
        zip: data.zip,
        phone: data.phone,
      }),
    });
    if (!res.ok) return false;
    const json = (await res.json().catch(() => null)) as { ok?: boolean } | null;
    return json?.ok === true;
  } catch {
    return false;
  }
}

/** Email-confirm-off: session can lag one tick behind signUp; RPC needs a JWT with auth.uid(). */
async function resolveAccessTokenAfterSignup(
  supabase: SupabaseClient,
  signupSessionToken: string | null | undefined,
  maxAttempts = 25,
  delayMs = 120,
): Promise<string | null> {
  const first = signupSessionToken?.trim();
  if (first) return first;
  for (let i = 0; i < maxAttempts; i++) {
    const session =
      typeof window === 'undefined'
        ? (await supabase.auth.getSession()).data.session
        : await resolveBrowserSession(supabase);
    const t = session?.access_token?.trim();
    if (t) return t;
    await new Promise((r) => setTimeout(r, delayMs));
  }
  return null;
}

async function ensureSignupClinicLinked(
  supabase: SupabaseClient,
  userId: string,
  data: SignUpData,
  signupAccessToken: string | null | undefined,
): Promise<void> {
  if (!hasSignupClinicLocationData(data)) return;

  const accessToken = await resolveAccessTokenAfterSignup(supabase, signupAccessToken ?? null);

  if (accessToken && (await tryAttachClinicViaApi(accessToken, data))) {
    return;
  }

  const { data: rpcOrgId, error: rpcErr } = await supabase.rpc('signup_attach_chiropractor_organization', {
    p_clinic_name: data.clinicName ?? '',
    p_address_line_1: data.address ?? '',
    p_city: data.city ?? '',
    p_state: data.state ?? '',
    p_zip_code: data.zip ?? '',
  });

  const rpcOk =
    !rpcErr &&
    rpcOrgId != null &&
    String(rpcOrgId).length > 0 &&
    String(rpcOrgId).toLowerCase() !== 'null';

  if (rpcOk) {
    if (accessToken?.trim()) {
      void requestOrganizationGeocode(accessToken.trim(), String(rpcOrgId));
    }
    return;
  }

  if (rpcErr) {
    console.warn('signup_attach_chiropractor_organization RPC skipped or failed:', rpcErr.message);
  }

  await attachClinicOrganizationFromSignup(supabase, userId, data, accessToken);

  const { data: chiroRow } = await supabase
    .from('chiropractors')
    .select('organization_id')
    .eq('id', userId)
    .maybeSingle();

  if (chiroRow?.organization_id) return;

  if (accessToken) {
    await tryAttachClinicViaApi(accessToken, data);
  }
}

export interface SignUpData {
  // Step 1: Account
  firstName: string;
  lastName: string;
  email: string;
  password: string;

  // Step 2: Professional Details
  college: string;
  graduationYear: string;
  licenseNumber: string;
  bio: string;
  /** Optional certifications. Does not replace any training field. */
  certifications?: string;

  // Step 3: Matching Data
  modalities: string[];
  focusAreas: string[];
  businessModel: string;
  insurances: string[];
  otherModality?: string;
  otherFocus?: string;
  otherInsurance?: string;

  // Step 4: Organization/Location
  clinicName: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  phone?: string;
  website: string;
  instagram: string;

  /** After full signup wizard: mark profile ready for staff license review */
  markReadyForReview?: boolean;
}

export interface PatientSignUpData {
  // Step 1: Account
  firstName: string;
  lastName: string;
  email: string;
  password: string;

  // Step 2: Personal Details
  phone?: string;
  dateOfBirth?: string;
  emergencyContact?: string;
  emergencyPhone?: string;

  // Step 3: Matching Preferences
  preferredModalities: string[];
  focusAreas: string[];
  preferredBusinessModel: string;
  insuranceType?: string;
  budgetRange?: string;

  // Step 4: Location & schedule
  city: string;
  state: string;
  zipCode: string;
  searchRadius: number; // miles
  preferredDays: string[];
  preferredTimes: string[];
}

export interface SignUpResult {
  success: boolean;
  error?: string;
  userId?: string;
  /** True when Supabase returned no session (email confirmation required). Wizard data may be in sessionStorage until first login. */
  needsEmailVerification?: boolean;
}

/** SessionStorage: full chiropractor wizard applied after email verify (password never stored). */
export const PENDING_CHIRO_SIGNUP_STORAGE_KEY = 'movyn.pending_chiro_signup.v1';
export const PENDING_PATIENT_SIGNUP_STORAGE_KEY = 'movyn.pending_patient_signup.v1';

type PendingChiroStoredV1 = {
  v: 1;
  userId: string;
  data: Omit<SignUpData, 'password'>;
  markReadyForReview?: boolean;
};

type PendingPatientStoredV1 = {
  v: 1;
  userId: string;
  data: Omit<PatientSignUpData, 'password'>;
};

function storePendingChiropractorSignup(
  userId: string,
  data: SignUpData,
  markReadyForReview?: boolean,
): void {
  if (typeof window === 'undefined') return;
  const { password: _drop, ...rest } = data;
  const payload: PendingChiroStoredV1 = { v: 1, userId, data: rest, markReadyForReview };
  try {
    sessionStorage.setItem(PENDING_CHIRO_SIGNUP_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* quota / private mode */
  }
}

function storePendingPatientSignup(userId: string, data: PatientSignUpData): void {
  if (typeof window === 'undefined') return;
  const { password: _drop, ...rest } = data;
  const payload: PendingPatientStoredV1 = { v: 1, userId, data: rest };
  try {
    sessionStorage.setItem(PENDING_PATIENT_SIGNUP_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* quota / private mode */
  }
}

/**
 * After email verification, apply stored chiropractor wizard data (junctions, clinic, review).
 * Call from /account once a session exists.
 */
export async function flushPendingChiropractorSignupIfAny(supabase: SupabaseClient): Promise<void> {
  if (typeof window === 'undefined') return;
  const raw = sessionStorage.getItem(PENDING_CHIRO_SIGNUP_STORAGE_KEY);
  if (!raw) return;
  let parsed: PendingChiroStoredV1;
  try {
    parsed = JSON.parse(raw) as PendingChiroStoredV1;
  } catch {
    sessionStorage.removeItem(PENDING_CHIRO_SIGNUP_STORAGE_KEY);
    return;
  }
  if (parsed.v !== 1 || !parsed.userId || !parsed.data) {
    sessionStorage.removeItem(PENDING_CHIRO_SIGNUP_STORAGE_KEY);
    return;
  }
  const session = await resolveBrowserSession(supabase);
  if (!session?.user?.id || session.user.id !== parsed.userId) return;

  const full: SignUpData = { ...parsed.data, password: '' };
  const res = await persistChiropractorSignupData(supabase, parsed.userId, full, {
    accessToken: session.access_token,
    markReadyForReview: parsed.markReadyForReview,
  });
  if (res.success) {
    sessionStorage.removeItem(PENDING_CHIRO_SIGNUP_STORAGE_KEY);
  } else {
    console.error('flushPendingChiropractorSignupIfAny:', res.error);
  }
}

export async function flushPendingPatientSignupIfAny(supabase: SupabaseClient): Promise<void> {
  if (typeof window === 'undefined') return;
  const raw = sessionStorage.getItem(PENDING_PATIENT_SIGNUP_STORAGE_KEY);
  if (!raw) return;
  let parsed: PendingPatientStoredV1;
  try {
    parsed = JSON.parse(raw) as PendingPatientStoredV1;
  } catch {
    sessionStorage.removeItem(PENDING_PATIENT_SIGNUP_STORAGE_KEY);
    return;
  }
  if (parsed.v !== 1 || !parsed.userId || !parsed.data) {
    sessionStorage.removeItem(PENDING_PATIENT_SIGNUP_STORAGE_KEY);
    return;
  }
  const session = await resolveBrowserSession(supabase);
  if (!session?.user?.id || session.user.id !== parsed.userId) return;

  const full: PatientSignUpData = { ...parsed.data, password: '' };
  const res = await persistPatientSignupData(supabase, parsed.userId, full);
  if (res.success) {
    sessionStorage.removeItem(PENDING_PATIENT_SIGNUP_STORAGE_KEY);
  } else {
    console.error('flushPendingPatientSignupIfAny:', res.error);
  }
}

async function persistChiropractorSignupData(
  supabase: SupabaseClient,
  userId: string,
  data: SignUpData,
  options: {
    accessToken: string | null | undefined;
    markReadyForReview?: boolean;
  },
): Promise<{ success: boolean; error?: string }> {
  const { error: profileError } = await supabase.from('profiles').upsert(
    {
      id: userId,
      first_name: data.firstName || null,
      last_name: data.lastName || null,
      email: data.email || null,
      updated_at: new Date().toISOString(),
      role: 'chiropractor',
    },
    { onConflict: 'id' },
  );

  if (profileError) {
    console.error('Profile upsert error:', profileError);
    return { success: false, error: profileError.message };
  }

  const chiropractorData = {
    id: userId,
    bio: data.bio || null,
    certifications: data.certifications?.trim() || null,
    chiropractic_college: data.college || null,
    graduation_year: data.graduationYear ? parseInt(data.graduationYear, 10) : null,
    license_number: data.licenseNumber || null,
    website_url: data.website || null,
    instagram_handle: data.instagram || null,
    other_modalities: data.otherModality?.trim() || null,
    other_focus_areas: data.otherFocus?.trim() || null,
    other_insurances: data.otherInsurance?.trim() || null,
    accepting_new_patients: true,
    updated_at: new Date().toISOString(),
  };

  let { error: chiroError } = await supabase.from('chiropractors').upsert(chiropractorData, {
    onConflict: 'id',
  });

  if (chiroError && (chiroError.code === '42703' || /column .* does not exist/i.test(chiroError.message))) {
    const {
      certifications: _certifications,
      other_modalities: _otherModalities,
      other_focus_areas: _otherFocus,
      other_insurances: _otherInsurance,
      ...core
    } = chiropractorData;
    const retry = await supabase.from('chiropractors').upsert(core, { onConflict: 'id' });
    chiroError = retry.error;
  }

  if (chiroError) {
    console.error('Chiropractor upsert error:', chiroError);
    return { success: false, error: chiroError.message };
  }

  const { error: junctionError } = await insertChiropractorJunctionSelections(supabase, userId, data);
  if (junctionError) {
    console.error('Could not save signup specialties (modalities, focus areas, payment, insurance):', junctionError);
  }

  const signupToken = options.accessToken?.trim();
  await ensureSignupClinicLinked(supabase, userId, data, signupToken);

  if (options.markReadyForReview) {
    const now = new Date().toISOString();
    const { error: reviewErr } = await supabase
      .from('chiropractors')
      .update({
        license_verification_status: 'pending_review',
        submitted_for_review_at: now,
        onboarding_completed_at: now,
        updated_at: now,
      })
      .eq('id', userId);
    if (reviewErr) {
      console.error('markReadyForReview update:', reviewErr);
    }
  }

  return { success: true };
}

async function persistPatientSignupData(
  supabase: SupabaseClient,
  userId: string,
  data: PatientSignUpData,
): Promise<{ success: boolean; error?: string }> {
  const { error: profileError } = await supabase.from('profiles').upsert(
    {
      id: userId,
      first_name: data.firstName || null,
      last_name: data.lastName || null,
      email: data.email || null,
      role: 'patient',
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'id' },
  );

  if (profileError) {
    console.error('Profile upsert error:', profileError);
    return { success: false, error: profileError.message };
  }

  const patientPayload = {
    id: userId,
    phone: data.phone?.trim() || null,
    date_of_birth: data.dateOfBirth?.trim() || null,
    emergency_contact: data.emergencyContact?.trim() || null,
    emergency_phone: data.emergencyPhone?.trim() || null,
    preferred_modalities: data.preferredModalities ?? [],
    focus_areas: data.focusAreas ?? [],
    preferred_business_model: data.preferredBusinessModel?.trim() || null,
    insurance_type: normalizePatientInsuranceForDb(data.insuranceType),
    budget_range: normalizePatientBudgetForDb(data.budgetRange),
    city: data.city?.trim() || null,
    state: data.state?.trim() || null,
    preferred_zip_code: data.zipCode?.trim() || null,
    search_radius_miles: clampSearchRadiusMiles(data.searchRadius ?? 25),
    preferred_days: data.preferredDays ?? [],
    preferred_times: data.preferredTimes ?? [],
    updated_at: new Date().toISOString(),
  };

  const { error: patientError } = await supabase.from('patients').upsert(patientPayload, {
    onConflict: 'id',
  });

  if (patientError) {
    console.error('Patient upsert error:', patientError);
    return { success: false, error: patientError.message };
  }

  return { success: true };
}

export async function checkLicenseExists(licenseNumber: string): Promise<boolean> {
  if (!licenseNumber?.trim()) return false;
  try {
    const supabase = createSupabaseClient();
    const { data } = await supabase
      .from('chiropractors')
      .select('license_number')
      .ilike('license_number', licenseNumber.trim())
      .limit(1)
      .maybeSingle();
    return !!data;
  } catch (err) {
    console.error('Error checking license exists:', err);
    return false;
  }
}

function newCommitToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/** Best-effort copy of pending_signup when the insert trigger has not applied it yet. */
async function commitStoredSignup(userId: string, commitToken: string): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    await fetch('/api/signup/commit-profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, commitToken }),
    });
  } catch {
    /* /auth/confirm applies metadata that is still on the auth user */
  }
}

/**
 * Register a new chiropractor user
 * Creates auth user and stores all data in chiropractors table
 * Uses JSON columns for arrays to work with existing database structure
 */
export async function signUpChiropractor(data: SignUpData): Promise<SignUpResult> {
  try {
    const supabase = createSupabaseClient();

    if (data.licenseNumber?.trim()) {
      const isTaken = await checkLicenseExists(data.licenseNumber);
      if (isTaken) {
        return { success: false, error: 'A chiropractor with this license number is already registered.' };
      }
    }

    const commitToken = newCommitToken();
    const pending = buildPendingChiroSignup(data, data.markReadyForReview);

    // Step 1: Create auth user
    // Note: If email confirmation is required, the user will be created but not confirmed
    const { data: authData, error: authError } = await supabase.auth.signUp({
      email: data.email,
      password: data.password,
      options: {
        data: {
          first_name: data.firstName,
          last_name: data.lastName,
          role: 'chiropractor',
          signup_commit_token: commitToken,
          pending_signup: pending,
        },
        emailRedirectTo: typeof window !== 'undefined'
          ? `${window.location.origin}/auth/confirm`
          : undefined,
      },
    });

    // Check if signup was successful
    if (authError) {
      console.error('Auth signup error:', {
        message: authError.message,
        status: authError.status,
        name: authError.name,
      });

      let errorMessage = authError.message || 'Failed to create account.';
      if (authError.message?.includes('Database error')) {
        errorMessage = 'Database error: There may be a database trigger or constraint issue. Please check the database logs or contact support.';
      } else if (authError.message?.includes('already registered')) {
        errorMessage = 'An account with this email already exists. Please sign in instead.';
      } else if (authError.message?.includes('Password')) {
        errorMessage = 'Password does not meet requirements. Please use a stronger password.';
      }
      return { success: false, error: errorMessage };
    }

    // Check if we have a user
    if (!authData?.user) {
      return { success: false, error: 'Failed to create user account. Please try again.' };
    }

    const userId = authData.user.id;

    if (!userId) {
      return { success: false, error: 'Failed to create user account. Please try again.' };
    }

    await commitStoredSignup(userId, commitToken);

    if (authData.session) {
      await supabase.auth.setSession({
        access_token: authData.session.access_token,
        refresh_token: authData.session.refresh_token,
      });

      const persisted = await persistChiropractorSignupData(supabase, userId, data, {
        accessToken: authData.session.access_token,
        markReadyForReview: data.markReadyForReview,
      });

      if (!persisted.success) {
        let errorMessage = 'Account created, but there was an issue saving your profile. ';
        const msg = persisted.error || '';
        if (msg.includes('42P01') || msg.toLowerCase().includes('does not exist')) {
          errorMessage += 'The database may be missing a migration.';
        } else {
          errorMessage += msg;
        }
        return { success: false, error: errorMessage, userId };
      }

      return { success: true, userId };
    }

    // Same-browser fallback if the server copy has not landed yet.
    storePendingChiropractorSignup(userId, data, data.markReadyForReview);
    return { success: true, userId, needsEmailVerification: true };
  } catch (error: any) {
    console.error('Sign up error:', error);
    return { success: false, error: error.message || 'An unexpected error occurred' };
  }
}

/**
 * Register a new patient user
 * Creates auth user and stores patient preferences in profiles and patients tables
 */
export async function signUpPatient(data: PatientSignUpData): Promise<SignUpResult> {
  try {
    const supabase = createSupabaseClient();

    const commitToken = newCommitToken();
    const pending = buildPendingPatientSignup(data);

    // Step 1: Create auth user
    const { data: authData, error: authError } = await supabase.auth.signUp({
      email: data.email,
      password: data.password,
      options: {
        data: {
          first_name: data.firstName,
          last_name: data.lastName,
          role: 'patient',
          signup_commit_token: commitToken,
          pending_signup: pending,
        },
        emailRedirectTo: typeof window !== 'undefined'
          ? `${window.location.origin}/auth/confirm`
          : undefined,
      },
    });

    if (authError) {
      console.error('Auth signup error:', authError);
      let errorMessage = authError.message || 'Failed to create account.';
      if (authError.message?.includes('already registered')) {
        errorMessage = 'An account with this email already exists. Please sign in instead.';
      }
      return { success: false, error: errorMessage };
    }

    if (!authData?.user) {
      return { success: false, error: 'Failed to create user account. Please try again.' };
    }

    const userId = authData.user.id;

    await commitStoredSignup(userId, commitToken);

    if (authData.session) {
      await supabase.auth.setSession({
        access_token: authData.session.access_token,
        refresh_token: authData.session.refresh_token,
      });

      const persisted = await persistPatientSignupData(supabase, userId, data);
      if (!persisted.success) {
        return {
          success: false,
          error: `Account created, but there was an issue saving your preferences. ${persisted.error || ''}`.trim(),
          userId,
        };
      }
      return { success: true, userId };
    }

    storePendingPatientSignup(userId, data);
    return { success: true, userId, needsEmailVerification: true };
  } catch (error: any) {
    console.error('Patient sign up error:', error);
    return { success: false, error: error.message || 'An unexpected error occurred' };
  }
}

/**
 * Helper function to infer philosophy from modalities
 */
function inferPhilosophy(modalities: string[]): string {
  if (!modalities || modalities.length === 0) {
    return 'Evidence-Based';
  }

  // Map modalities to philosophies
  const vitalisticModalities = ['SOT', 'TRT', 'Webster'];
  const evidenceModalities = ['Activator', 'Cox'];
  const traditionalModalities = ['Gonstead', 'Diversified', 'Thompson'];

  if (modalities.some(m => vitalisticModalities.includes(m))) {
    return 'Vitalistic';
  }
  if (modalities.some(m => evidenceModalities.includes(m))) {
    return 'Evidence-Based';
  }
  if (modalities.some(m => traditionalModalities.includes(m))) {
    return 'Traditional';
  }

  return 'Evidence-Based';
}


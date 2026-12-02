/**
 * Signup wizard payload stored on the auth user until it is copied onto
 * profiles / chiropractors / organizations. Password is never included.
 * Safe to import from client components.
 */

export type PendingChiroSignup = {
  kind: 'chiropractor';
  firstName: string;
  lastName: string;
  email: string;
  bio: string;
  college: string;
  graduationYear: string;
  licenseNumber: string;
  modalities: string[];
  focusAreas: string[];
  businessModel: string;
  /** Carrier names as stored on `insurances.name` (BCBS already expanded). */
  insurances: string[];
  otherModality: string;
  otherFocus: string;
  otherInsurance: string;
  certifications: string;
  clinicName: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  phone: string;
  website: string;
  instagram: string;
  markReadyForReview: boolean;
};

export type PendingPatientSignup = {
  kind: 'patient';
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  dateOfBirth: string;
  emergencyContact: string;
  emergencyPhone: string;
  preferredModalities: string[];
  focusAreas: string[];
  preferredBusinessModel: string;
  insuranceType: string;
  budgetRange: string;
  city: string;
  state: string;
  zipCode: string;
  searchRadius: number;
  preferredDays: string[];
  preferredTimes: string[];
};

export type PendingSignup = PendingChiroSignup | PendingPatientSignup;

/** Signup form uses BCBS; the insurances table uses the full carrier name. */
const SIGNUP_INSURANCE_TO_DB_NAME: Record<string, string> = {
  BCBS: 'Blue Cross Blue Shield',
  Aetna: 'Aetna',
  Cigna: 'Cigna',
  UnitedHealthcare: 'UnitedHealthcare',
  Medicare: 'Medicare',
  Medicaid: 'Medicaid',
};

export function mapInsuranceLabelToDb(label: string): string {
  const trimmed = label.trim();
  return SIGNUP_INSURANCE_TO_DB_NAME[trimmed] ?? trimmed;
}

export function mapSignupBusinessModelToPaymentModelName(raw: string): string | null {
  const k = raw?.toLowerCase().trim();
  if (k === 'cash') return 'Cash';
  if (k === 'insurance') return 'Insurance';
  if (k === 'hybrid') return 'Hybrid';
  if (raw === 'Cash' || raw === 'Insurance' || raw === 'Hybrid') return raw;
  return null;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function strList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => str(item)).filter(Boolean);
}

type ChiroFieldSource = {
  firstName?: string;
  lastName?: string;
  email?: string;
  bio?: string;
  college?: string;
  graduationYear?: string;
  licenseNumber?: string;
  modalities?: string[];
  focusAreas?: string[];
  businessModel?: string;
  insurances?: string[];
  otherModality?: string;
  otherFocus?: string;
  otherInsurance?: string;
  certifications?: string;
  clinicName?: string;
  address?: string;
  city?: string;
  state?: string;
  zip?: string;
  phone?: string;
  website?: string;
  instagram?: string;
  password?: string;
  markReadyForReview?: boolean;
};

export function buildPendingChiroSignup(
  data: ChiroFieldSource,
  markReadyForReview?: boolean,
): PendingChiroSignup {
  return {
    kind: 'chiropractor',
    firstName: str(data.firstName),
    lastName: str(data.lastName),
    email: str(data.email),
    bio: str(data.bio),
    college: str(data.college),
    graduationYear: str(data.graduationYear),
    licenseNumber: str(data.licenseNumber),
    modalities: strList(data.modalities),
    focusAreas: strList(data.focusAreas),
    businessModel: str(data.businessModel),
    insurances: strList(data.insurances).map(mapInsuranceLabelToDb),
    otherModality: str(data.otherModality),
    otherFocus: str(data.otherFocus),
    otherInsurance: str(data.otherInsurance),
    certifications: str(data.certifications),
    clinicName: str(data.clinicName),
    address: str(data.address),
    city: str(data.city),
    state: str(data.state),
    zip: str(data.zip),
    phone: str(data.phone),
    website: str(data.website),
    instagram: str(data.instagram),
    markReadyForReview: markReadyForReview === true || data.markReadyForReview === true,
  };
}

type PatientFieldSource = {
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  dateOfBirth?: string;
  emergencyContact?: string;
  emergencyPhone?: string;
  preferredModalities?: string[];
  focusAreas?: string[];
  preferredBusinessModel?: string;
  insuranceType?: string;
  budgetRange?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  searchRadius?: number;
  preferredDays?: string[];
  preferredTimes?: string[];
  password?: string;
};

export function buildPendingPatientSignup(data: PatientFieldSource): PendingPatientSignup {
  const radius = typeof data.searchRadius === 'number' && Number.isFinite(data.searchRadius) ? data.searchRadius : 25;
  return {
    kind: 'patient',
    firstName: str(data.firstName),
    lastName: str(data.lastName),
    email: str(data.email),
    phone: str(data.phone),
    dateOfBirth: str(data.dateOfBirth),
    emergencyContact: str(data.emergencyContact),
    emergencyPhone: str(data.emergencyPhone),
    preferredModalities: strList(data.preferredModalities),
    focusAreas: strList(data.focusAreas),
    preferredBusinessModel: str(data.preferredBusinessModel),
    insuranceType: str(data.insuranceType),
    budgetRange: str(data.budgetRange),
    city: str(data.city),
    state: str(data.state),
    zipCode: str(data.zipCode),
    searchRadius: radius,
    preferredDays: strList(data.preferredDays),
    preferredTimes: strList(data.preferredTimes),
  };
}

export function isPendingSignup(value: unknown): value is PendingSignup {
  if (!value || typeof value !== 'object') return false;
  const kind = (value as { kind?: unknown }).kind;
  return kind === 'chiropractor' || kind === 'patient';
}

/** Only same-origin relative paths. Blocks protocol-relative open redirects. */
export function safeNextPath(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\') || raw.includes('://')) {
    return '/account';
  }
  return raw;
}

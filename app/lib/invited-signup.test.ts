import { describe, expect, it } from 'vitest';

import { composeChiropractorBio } from './compose-chiropractor-bio';
import { isListedOnPublicMap, PUBLIC_DIRECTORY_LICENSE_STATUS } from './license-visibility';
import { profileImageRejection } from './profile-image';
import {
  buildPendingChiroSignup,
  mapInsuranceLabelToDb,
  mapSignupBusinessModelToPaymentModelName,
  safeNextPath,
} from './signup-pending';
import { otpTypesToTry } from './supabase-auth-verify-url';
import { renderConfirmRecovery } from './auth-confirm-page';

describe('signup pending payload', () => {
  it('keeps the password out of the stored wizard and maps BCBS', () => {
    const pending = buildPendingChiroSignup(
      {
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
        password: 'secret-password',
        clinicName: 'Main Street Chiropractic',
        address: '123 Main St',
        city: 'Des Moines',
        state: 'IA',
        zip: '50309',
        phone: '515-555-0100',
        bio: 'Hands-on care.',
        insurances: ['BCBS', 'Aetna'],
        businessModel: 'hybrid',
        modalities: ['Dry Needling'],
        focusAreas: ['Nervous System Based'],
        otherInsurance: 'Wellmark',
      },
      true,
    );

    expect(pending).not.toHaveProperty('password');
    expect(JSON.stringify(pending)).not.toContain('secret-password');
    expect(pending.insurances).toEqual(['Blue Cross Blue Shield', 'Aetna']);
    expect(pending.otherInsurance).toBe('Wellmark');
    expect(pending.phone).toBe('515-555-0100');
    expect(pending.clinicName).toBe('Main Street Chiropractic');
    expect(pending.markReadyForReview).toBe(true);
    expect(mapInsuranceLabelToDb('BCBS')).toBe('Blue Cross Blue Shield');
    expect(mapSignupBusinessModelToPaymentModelName('hybrid')).toBe('Hybrid');
    expect(mapSignupBusinessModelToPaymentModelName('cash')).toBe('Cash');
    expect(mapSignupBusinessModelToPaymentModelName('insurance')).toBe('Insurance');
  });
});

describe('email confirmation', () => {
  it('tries signup when a link was tagged as email', () => {
    expect(otpTypesToTry('email')).toEqual(['email', 'signup']);
    expect(otpTypesToTry('magiclink')).toEqual(['magiclink']);
  });

  it('rejects open redirects', () => {
    expect(safeNextPath('/account')).toBe('/account');
    expect(safeNextPath('//evil.example')).toBe('/account');
    expect(safeNextPath('https://evil.example')).toBe('/account');
  });

  it('offers a new confirmation email when the link cannot be used', () => {
    const html = renderConfirmRecovery('This confirmation link was already used or has expired.');
    expect(html).toContain('Send a new confirmation email');
    expect(html).toContain('/api/auth/resend-confirmation');
    expect(html).not.toContain('Confirm your email before signing in');
  });
});

describe('public map visibility', () => {
  it('lists only approved profiles', () => {
    expect(PUBLIC_DIRECTORY_LICENSE_STATUS).toBe('approved');
    expect(isListedOnPublicMap('approved')).toBe(true);
    expect(isListedOnPublicMap('pending_review')).toBe(false);
    expect(isListedOnPublicMap('draft')).toBe(false);
    expect(isListedOnPublicMap('rejected')).toBe(false);
    expect(isListedOnPublicMap(null)).toBe(false);
  });
});

describe('profile photos', () => {
  it('accepts jpeg and png, including a missing mobile mime type', () => {
    expect(profileImageRejection({ name: 'headshot.jpg', type: 'image/jpeg', size: 1000 })).toBeNull();
    expect(profileImageRejection({ name: 'family.png', type: 'image/png', size: 1000 })).toBeNull();
    expect(profileImageRejection({ name: 'camera.JPEG', type: '', size: 1000 })).toBeNull();
  });

  it('explains heic and oversize files', () => {
    expect(profileImageRejection({ name: 'img.heic', type: 'image/heic', size: 1000 })).toMatch(/HEIC/);
    expect(profileImageRejection({ name: 'big.jpg', type: 'image/jpeg', size: 6 * 1024 * 1024 })).toMatch(/5MB/);
    expect(profileImageRejection({ name: 'notes.pdf', type: 'application/pdf', size: 1000 })).toMatch(/JPEG or PNG/);
  });
});

describe('bio draft', () => {
  it('uses the details already entered and never returns empty', () => {
    const bio = composeChiropractorBio({
      firstName: 'Adam',
      lastName: 'Ng',
      college: 'Palmer',
      city: 'Des Moines',
      modalities: ['Dry Needling', 'Shockwave Therapy'],
      focusAreas: ['Nervous System Based'],
      businessModel: 'hybrid',
    });
    expect(bio.length).toBeGreaterThan(40);
    expect(bio).toContain('Adam Ng');
    expect(bio).toContain('Dry Needling');
    expect(bio).toContain('cash and insurance');
    expect(composeChiropractorBio({}).length).toBeGreaterThan(20);
  });
});

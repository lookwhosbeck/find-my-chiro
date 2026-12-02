export type BioDraftInput = {
  firstName?: string;
  lastName?: string;
  college?: string;
  graduationYear?: string;
  clinicName?: string;
  city?: string;
  state?: string;
  modalities?: string[];
  focusAreas?: string[];
  businessModel?: string;
  certifications?: string;
};

function cleanList(values: string[] | undefined, limit: number): string[] {
  return (values ?? []).map((v) => v.trim()).filter(Boolean).slice(0, limit);
}

function joinList(values: string[]): string {
  if (values.length === 0) return '';
  if (values.length === 1) return values[0];
  if (values.length === 2) return `${values[0]} and ${values[1]}`;
  return `${values.slice(0, -1).join(', ')}, and ${values[values.length - 1]}`;
}

/**
 * Professional bio drafted from details the chiropractor already entered.
 * Used when no model is configured, and as the fallback when a model call fails.
 */
export function composeChiropractorBio(input: BioDraftInput): string {
  const name = [input.firstName, input.lastName].map((p) => p?.trim()).filter(Boolean).join(' ');
  const who = name ? `Dr. ${name}` : 'I';
  const placeBits = [input.city?.trim(), input.state?.trim()].filter(Boolean);
  const place = placeBits.join(', ');
  const clinic = input.clinicName?.trim();
  const college = input.college?.trim();
  const year = input.graduationYear?.trim();
  const techniques = cleanList(input.modalities, 4);
  const focus = cleanList(input.focusAreas, 4);
  const certs = input.certifications?.trim();

  const where = clinic && place ? ` at ${clinic} in ${place}` : clinic ? ` at ${clinic}` : place ? ` in ${place}` : '';
  const training =
    college && year ? ` I graduated from ${college} in ${year}.` : college ? ` I graduated from ${college}.` : '';

  const model = input.businessModel?.toLowerCase().trim();
  const payment =
    model === 'cash'
      ? ' The practice is cash-based.'
      : model === 'insurance'
        ? ' The practice works with insurance.'
        : model === 'hybrid'
          ? ' The practice offers both cash and insurance visits.'
          : '';

  const techniqueSentence = techniques.length
    ? ` Care includes ${joinList(techniques)}.`
    : '';
  const focusSentence = focus.length ? ` Patients often come in for ${joinList(focus).toLowerCase()}.` : '';
  const certSentence = certs ? ` Additional certification: ${certs}.` : '';

  const opening = name
    ? `${who} is a chiropractor${where}.`
    : `I am a chiropractor${where}.`;

  const bio = `${opening}${training}${techniqueSentence}${focusSentence}${payment}${certSentence}`.replace(/\s+/g, ' ').trim();
  if (bio.length > 40) return bio;
  return 'I am a chiropractor focused on clear, practical care. I will add more about my approach, techniques, and the patients I work with.';
}

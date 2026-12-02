import { createClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';

import { composeChiropractorBio, type BioDraftInput } from '@/app/lib/compose-chiropractor-bio';

export const dynamic = 'force-dynamic';

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function strList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => (typeof item === 'string' ? item.trim() : '')).filter(Boolean).slice(0, 12);
}

function draftFrom(body: Record<string, unknown>): BioDraftInput {
  return {
    firstName: str(body.firstName),
    lastName: str(body.lastName),
    college: str(body.college),
    graduationYear: str(body.graduationYear),
    clinicName: str(body.clinicName),
    city: str(body.city),
    state: str(body.state),
    modalities: strList(body.modalities),
    focusAreas: strList(body.focusAreas),
    businessModel: str(body.businessModel),
    certifications: str(body.certifications),
  };
}

async function modelBio(input: BioDraftInput): Promise<string | null> {
  const gatewayKey = process.env.AI_GATEWAY_API_KEY?.trim();
  const openAiKey = process.env.OPENAI_API_KEY?.trim();
  const apiKey = gatewayKey || openAiKey;
  if (!apiKey) return null;

  const base = gatewayKey
    ? 'https://ai-gateway.vercel.sh/v1'
    : (process.env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(/\/$/, '');
  const model = process.env.BIO_MODEL?.trim() || 'gpt-4o-mini';

  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      temperature: 0.4,
      messages: [
        {
          role: 'system',
          content:
            'Write a short professional chiropractor bio in first person, 2 to 4 sentences. Use only the facts provided. Do not invent years of experience, awards, or clinical outcomes. No markdown.',
        },
        { role: 'user', content: JSON.stringify(input) },
      ],
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Bio model ${res.status}: ${text.slice(0, 180)}`);
  }
  const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const content = json.choices?.[0]?.message?.content?.trim() ?? '';
  return content || null;
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) {
    return NextResponse.json({ error: 'Missing bio details.' }, { status: 400 });
  }
  const input = draftFrom(body);
  const draft = composeChiropractorBio(input);

  const authHeader = req.headers.get('authorization');
  const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!bearer) {
    return NextResponse.json({ bio: draft, source: 'draft' });
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (url && anon && url !== 'https://placeholder.supabase.co') {
    const supabase = createClient(url, anon, {
      global: { headers: { Authorization: `Bearer ${bearer}` } },
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) {
      return NextResponse.json({ bio: draft, source: 'draft' });
    }
  }

  try {
    const generated = await modelBio(input);
    if (generated) return NextResponse.json({ bio: generated, source: 'model' });
  } catch (e) {
    console.error('bio generate:', e);
    return NextResponse.json({
      bio: draft,
      source: 'draft',
      warning: 'The writing service did not respond. A draft from your details is filled in — edit it before you save.',
    });
  }

  return NextResponse.json({ bio: draft, source: 'draft' });
}

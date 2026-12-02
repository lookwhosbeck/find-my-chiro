-- Persist signup wizard data before email confirmation, and extend matching options
-- requested by founding chiropractors (techniques, focus, other text, certifications, family photo).

ALTER TABLE public.chiropractors
  ADD COLUMN IF NOT EXISTS other_modalities text,
  ADD COLUMN IF NOT EXISTS other_focus_areas text,
  ADD COLUMN IF NOT EXISTS other_insurances text,
  ADD COLUMN IF NOT EXISTS certifications text,
  ADD COLUMN IF NOT EXISTS family_photo_url text;

COMMENT ON COLUMN public.chiropractors.other_modalities IS 'Free-text technique that is not in the modalities list.';
COMMENT ON COLUMN public.chiropractors.other_focus_areas IS 'Free-text focus area that is not in the focus_areas list.';
COMMENT ON COLUMN public.chiropractors.other_insurances IS 'Free-text insurer or payment option that is not in the insurances list.';
COMMENT ON COLUMN public.chiropractors.certifications IS 'Optional certifications the chiropractor typed. Training fields are unchanged.';
COMMENT ON COLUMN public.chiropractors.family_photo_url IS 'Optional family or practice photo. Headshot stays on profiles.avatar_url.';

INSERT INTO public.modalities (name) VALUES
  ('Spinal Decompression'),
  ('Cold Laser'),
  ('Class IV Laser'),
  ('Shockwave Therapy'),
  ('Dry Needling'),
  ('Acupuncture'),
  ('Muscle Stimulation'),
  ('Ultrasound'),
  ('Neuropathy'),
  ('Functional Medicine')
ON CONFLICT (name) DO NOTHING;

INSERT INTO public.focus_areas (name) VALUES ('Nervous System Based')
ON CONFLICT (name) DO NOTHING;

-- Platform admins are granted in the database, not from the signup form:
--   UPDATE public.profiles SET role = 'admin' WHERE lower(email) = lower('person@example.com');

CREATE OR REPLACE FUNCTION public.apply_pending_signup(p_user_id uuid, p_pending jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_kind text;
  v_org_id uuid;
  v_year integer;
  v_mark boolean;
  v_payment text;
BEGIN
  IF p_pending IS NULL OR jsonb_typeof(p_pending) <> 'object' THEN
    RETURN;
  END IF;

  v_kind := p_pending->>'kind';

  IF v_kind = 'chiropractor' THEN
    v_year := NULL;
    IF COALESCE(p_pending->>'graduationYear', '') ~ '^[0-9]{4}$' THEN
      v_year := (p_pending->>'graduationYear')::integer;
    END IF;
    v_mark := COALESCE(p_pending->>'markReadyForReview', '') = 'true';

    UPDATE public.profiles
    SET
      first_name = COALESCE(NULLIF(trim(p_pending->>'firstName'), ''), first_name),
      last_name = COALESCE(NULLIF(trim(p_pending->>'lastName'), ''), last_name),
      email = COALESCE(NULLIF(trim(p_pending->>'email'), ''), email),
      role = 'chiropractor',
      updated_at = now()
    WHERE id = p_user_id;

    UPDATE public.chiropractors
    SET
      bio = COALESCE(NULLIF(trim(p_pending->>'bio'), ''), bio),
      chiropractic_college = COALESCE(NULLIF(trim(p_pending->>'college'), ''), chiropractic_college),
      graduation_year = COALESCE(v_year, graduation_year),
      license_number = COALESCE(NULLIF(trim(p_pending->>'licenseNumber'), ''), license_number),
      website_url = COALESCE(NULLIF(trim(p_pending->>'website'), ''), website_url),
      instagram_handle = COALESCE(NULLIF(trim(p_pending->>'instagram'), ''), instagram_handle),
      other_modalities = COALESCE(NULLIF(trim(p_pending->>'otherModality'), ''), other_modalities),
      other_focus_areas = COALESCE(NULLIF(trim(p_pending->>'otherFocus'), ''), other_focus_areas),
      other_insurances = COALESCE(NULLIF(trim(p_pending->>'otherInsurance'), ''), other_insurances),
      certifications = COALESCE(NULLIF(trim(p_pending->>'certifications'), ''), certifications),
      accepting_new_patients = true,
      license_verification_status = CASE
        WHEN v_mark AND license_verification_status IN ('draft', 'pending_review') THEN 'pending_review'
        ELSE license_verification_status
      END,
      submitted_for_review_at = CASE
        WHEN v_mark THEN COALESCE(submitted_for_review_at, now())
        ELSE submitted_for_review_at
      END,
      onboarding_completed_at = CASE
        WHEN v_mark THEN COALESCE(onboarding_completed_at, now())
        ELSE onboarding_completed_at
      END,
      updated_at = now()
    WHERE id = p_user_id;

    IF jsonb_typeof(p_pending->'modalities') = 'array' THEN
      INSERT INTO public.chiropractor_modalities (chiropractor_id, modality_id)
      SELECT p_user_id, m.id
      FROM public.modalities m
      WHERE m.name IN (SELECT jsonb_array_elements_text(p_pending->'modalities'))
      ON CONFLICT DO NOTHING;
    END IF;

    IF jsonb_typeof(p_pending->'focusAreas') = 'array' THEN
      INSERT INTO public.chiropractor_focus_areas (chiropractor_id, focus_area_id)
      SELECT p_user_id, f.id
      FROM public.focus_areas f
      WHERE f.name IN (SELECT jsonb_array_elements_text(p_pending->'focusAreas'))
      ON CONFLICT DO NOTHING;
    END IF;

    IF jsonb_typeof(p_pending->'insurances') = 'array' THEN
      INSERT INTO public.chiropractor_insurances (chiropractor_id, insurance_id)
      SELECT p_user_id, i.id
      FROM public.insurances i
      WHERE i.name IN (SELECT jsonb_array_elements_text(p_pending->'insurances'))
      ON CONFLICT DO NOTHING;
    END IF;

    v_payment := CASE lower(trim(COALESCE(p_pending->>'businessModel', '')))
      WHEN 'cash' THEN 'Cash'
      WHEN 'insurance' THEN 'Insurance'
      WHEN 'hybrid' THEN 'Hybrid'
      WHEN 'cash-based' THEN 'Cash'
      ELSE NULL
    END;
    IF v_payment IS NOT NULL THEN
      INSERT INTO public.chiropractor_payment_models (chiropractor_id, payment_model_id)
      SELECT p_user_id, pm.id
      FROM public.payment_models pm
      WHERE pm.name = v_payment
      ON CONFLICT DO NOTHING;
    END IF;

    SELECT organization_id INTO v_org_id FROM public.chiropractors WHERE id = p_user_id;

    IF COALESCE(trim(p_pending->>'clinicName'), '') = ''
       AND COALESCE(trim(p_pending->>'address'), '') = ''
       AND COALESCE(trim(p_pending->>'city'), '') = ''
       AND COALESCE(trim(p_pending->>'state'), '') = ''
       AND COALESCE(trim(p_pending->>'zip'), '') = ''
       AND COALESCE(trim(p_pending->>'phone'), '') = '' THEN
      RETURN;
    END IF;

    IF v_org_id IS NULL THEN
      INSERT INTO public.organizations (
        name, address_line_1, city, state, zip_code, phone, created_by
      )
      VALUES (
        COALESCE(NULLIF(trim(p_pending->>'clinicName'), ''), 'My practice'),
        NULLIF(trim(p_pending->>'address'), ''),
        NULLIF(trim(p_pending->>'city'), ''),
        NULLIF(trim(p_pending->>'state'), ''),
        NULLIF(trim(p_pending->>'zip'), ''),
        NULLIF(trim(p_pending->>'phone'), ''),
        p_user_id
      )
      RETURNING id INTO v_org_id;

      UPDATE public.chiropractors
      SET organization_id = v_org_id, updated_at = now()
      WHERE id = p_user_id AND organization_id IS NULL;
    ELSE
      UPDATE public.organizations
      SET
        name = COALESCE(NULLIF(trim(p_pending->>'clinicName'), ''), name),
        address_line_1 = COALESCE(NULLIF(trim(p_pending->>'address'), ''), address_line_1),
        city = COALESCE(NULLIF(trim(p_pending->>'city'), ''), city),
        state = COALESCE(NULLIF(trim(p_pending->>'state'), ''), state),
        zip_code = COALESCE(NULLIF(trim(p_pending->>'zip'), ''), zip_code),
        phone = COALESCE(NULLIF(trim(p_pending->>'phone'), ''), phone),
        updated_at = now()
      WHERE id = v_org_id;
    END IF;

  ELSIF v_kind = 'patient' THEN
    UPDATE public.profiles
    SET
      first_name = COALESCE(NULLIF(trim(p_pending->>'firstName'), ''), first_name),
      last_name = COALESCE(NULLIF(trim(p_pending->>'lastName'), ''), last_name),
      email = COALESCE(NULLIF(trim(p_pending->>'email'), ''), email),
      role = 'patient',
      updated_at = now()
    WHERE id = p_user_id;

    UPDATE public.patients
    SET
      phone = COALESCE(NULLIF(trim(p_pending->>'phone'), ''), phone),
      date_of_birth = CASE
        WHEN COALESCE(p_pending->>'dateOfBirth', '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        THEN (p_pending->>'dateOfBirth')::date
        ELSE date_of_birth
      END,
      emergency_contact = COALESCE(NULLIF(trim(p_pending->>'emergencyContact'), ''), emergency_contact),
      emergency_phone = COALESCE(NULLIF(trim(p_pending->>'emergencyPhone'), ''), emergency_phone),
      preferred_business_model = COALESCE(NULLIF(trim(p_pending->>'preferredBusinessModel'), ''), preferred_business_model),
      insurance_type = CASE
        WHEN lower(trim(COALESCE(p_pending->>'insuranceType', ''))) IN ('', 'none') THEN insurance_type
        ELSE trim(p_pending->>'insuranceType')
      END,
      budget_range = CASE
        WHEN lower(trim(COALESCE(p_pending->>'budgetRange', ''))) IN ('', 'none') THEN budget_range
        ELSE trim(p_pending->>'budgetRange')
      END,
      city = COALESCE(NULLIF(trim(p_pending->>'city'), ''), city),
      state = COALESCE(NULLIF(trim(p_pending->>'state'), ''), state),
      preferred_zip_code = COALESCE(NULLIF(trim(p_pending->>'zipCode'), ''), preferred_zip_code),
      preferred_modalities = CASE
        WHEN jsonb_typeof(p_pending->'preferredModalities') = 'array'
          AND jsonb_array_length(p_pending->'preferredModalities') > 0
        THEN ARRAY(SELECT jsonb_array_elements_text(p_pending->'preferredModalities'))
        ELSE preferred_modalities
      END,
      focus_areas = CASE
        WHEN jsonb_typeof(p_pending->'focusAreas') = 'array'
          AND jsonb_array_length(p_pending->'focusAreas') > 0
        THEN ARRAY(SELECT jsonb_array_elements_text(p_pending->'focusAreas'))
        ELSE focus_areas
      END,
      preferred_days = CASE
        WHEN jsonb_typeof(p_pending->'preferredDays') = 'array'
          AND jsonb_array_length(p_pending->'preferredDays') > 0
        THEN ARRAY(SELECT jsonb_array_elements_text(p_pending->'preferredDays'))
        ELSE preferred_days
      END,
      preferred_times = CASE
        WHEN jsonb_typeof(p_pending->'preferredTimes') = 'array'
          AND jsonb_array_length(p_pending->'preferredTimes') > 0
        THEN ARRAY(SELECT jsonb_array_elements_text(p_pending->'preferredTimes'))
        ELSE preferred_times
      END,
      updated_at = now()
    WHERE id = p_user_id;
  END IF;
END;
$$;

ALTER FUNCTION public.apply_pending_signup(uuid, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.apply_pending_signup(uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.apply_pending_signup(uuid, jsonb) FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.bootstrap_profiles_from_auth_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r text;
  role_val public.user_role;
BEGIN
  r := NEW.raw_user_meta_data->>'role';
  IF r IS NULL OR r = '' OR r NOT IN ('patient', 'chiropractor', 'admin') THEN
    r := 'patient';
  END IF;
  role_val := r::public.user_role;

  INSERT INTO public.profiles (id, email, first_name, last_name, role, updated_at)
  VALUES (
    NEW.id,
    NEW.email,
    NULLIF(TRIM(NEW.raw_user_meta_data->>'first_name'), ''),
    NULLIF(TRIM(NEW.raw_user_meta_data->>'last_name'), ''),
    role_val,
    NOW()
  )
  ON CONFLICT (id) DO UPDATE SET
    email = COALESCE(EXCLUDED.email, public.profiles.email),
    first_name = COALESCE(EXCLUDED.first_name, public.profiles.first_name),
    last_name = COALESCE(EXCLUDED.last_name, public.profiles.last_name),
    updated_at = NOW();

  IF role_val = 'chiropractor'::public.user_role THEN
    INSERT INTO public.chiropractors (id, accepting_new_patients, updated_at)
    VALUES (NEW.id, true, NOW())
    ON CONFLICT (id) DO NOTHING;
  ELSIF role_val = 'patient'::public.user_role THEN
    INSERT INTO public.patients (id, updated_at)
    VALUES (NEW.id, NOW())
    ON CONFLICT (id) DO NOTHING;
  END IF;

  -- Email confirmation is on: the browser has no JWT yet, so the wizard has to
  -- land here (from raw_user_meta_data) or it only exists in that browser's sessionStorage.
  BEGIN
    PERFORM public.apply_pending_signup(NEW.id, NEW.raw_user_meta_data->'pending_signup');
    UPDATE auth.users
    SET raw_user_meta_data = COALESCE(raw_user_meta_data, '{}'::jsonb)
      - 'pending_signup'
      - 'signup_commit_token'
    WHERE id = NEW.id;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'apply_pending_signup failed for %: %', NEW.id, SQLERRM;
  END;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.bootstrap_profiles_from_auth_user() OWNER TO postgres;

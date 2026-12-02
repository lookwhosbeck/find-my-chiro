"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import {
  GlobeIcon,
  InstagramLogoIcon,
  MagicWandIcon,
  InfoCircledIcon,
  CheckCircledIcon,
  CheckIcon,
} from "@radix-ui/react-icons";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { SignupSplitShell } from "../components/SignupSplitShell";
import layoutStyles from "../components/SignupSplitShell.module.css";
import { signUpChiropractor, type SignUpData } from "../lib/auth";
import {
  CHIRO_INSURANCE_OPTIONS,
  FOCUS_AREA_OPTIONS,
  MODALITY_OPTIONS,
} from "../account/constants";
import {
  getChiropracticColleges,
  type ChiropracticCollege,
} from "../lib/queries";
import { resolveBrowserSession } from "../lib/auth-session-client";
import { supabase } from "../lib/supabase";

const steps = [
  { number: 1, label: "Membership" },
  { number: 2, label: "Account" },
  { number: 3, label: "Professional Details" },
  { number: 4, label: "Matching" },
  { number: 5, label: "Organization" },
];

/** Display copy aligned with Figma membership cards (117:1677 monthly, 117:1724 annual) */
const CHIRO_MEMBERSHIP_FEATURES = [
  "Profile and license verification",
  "Chiropractor Network Messaging",
  "Send and Receive Referrals",
  "Chiropractor Community Groups",
  "Boosted profile placement",
  "Request new features",
] as const;

const CHIRO_PLAN_DISPLAY = {
  monthly: { priceLine: "$30/month", billingNote: "(Billed monthly)" },
  annual: { priceLine: "$24/month", billingNote: "(Billed annually)" },
} as const;

type SignupPlan = "free" | "monthly" | "annual" | "founding";

type ChiropractorSignupFlowProps = {
  /** Public checkout, or the unlisted review signup that skips Stripe. */
  mode?: "public" | "review";
};

type PaidCheckoutInfo = {
  email: string;
  plan: SignupPlan;
  subscriptionStatus: string;
};

export function ChiropractorSignupFlow({
  mode = "public",
}: ChiropractorSignupFlowProps) {
  const isReview = mode === "review";
  const router = useRouter();
  const [step, setStep] = useState(1);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitSuccess, setSubmitSuccess] = useState(false);
  const [needsEmailVerify, setNeedsEmailVerify] = useState(false);
  const [verifyCheckoutLoading, setVerifyCheckoutLoading] = useState(false);
  const [checkoutStartLoading, setCheckoutStartLoading] = useState(false);
  const [finalSubmitLoading, setFinalSubmitLoading] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteLoading, setInviteLoading] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteSentTo, setInviteSentTo] = useState<string | null>(null);
  const [paidCheckoutInfo, setPaidCheckoutInfo] =
    useState<PaidCheckoutInfo | null>(null);
  const [reviewReady, setReviewReady] = useState(false);
  const [step1Billing, setStep1Billing] = useState<"monthly" | "annual">(
    "monthly",
  );
  const [foundingOffer, setFoundingOffer] = useState<{
    available: boolean;
    remaining: number;
  } | null>(isReview ? { available: false, remaining: 0 } : null);
  const [bioStatus, setBioStatus] = useState<string | null>(null);
  const [bioBusy, setBioBusy] = useState(false);
  const [matchTab, setMatchTab] = useState<
    "modalities" | "focus" | "insurance"
  >("modalities");
  const [colleges, setColleges] = useState<ChiropracticCollege[]>([]);
  const [isLoadingColleges, setIsLoadingColleges] = useState(true);
  const [formData, setFormData] = useState({
    firstName: "",
    lastName: "",
    email: "",
    password: "",
    college: "",
    graduationYear: "2015",
    licenseNumber: "",
    bio: "",
    certifications: "",
    modalities: [] as string[],
    focusAreas: [] as string[],
    businessModel: "",
    insurances: [] as string[],
    otherModality: "",
    otherFocus: "",
    otherInsurance: "",
    clinicName: "",
    address: "",
    city: "",
    state: "",
    zip: "",
    phone: "",
    website: "",
    instagram: "",
    signupPlan: "free" as SignupPlan,
  });

  const formDataRef = useRef(formData);
  formDataRef.current = formData;
  const verifiedSessionRef = useRef<string | null>(null);

  const loadColleges = useCallback(async () => {
    setIsLoadingColleges(true);
    try {
      const collegesData = await getChiropracticColleges();
      setColleges(collegesData);
      if (collegesData.length > 0) {
        setFormData((prev) => {
          if (!prev.college) {
            return { ...prev, college: collegesData[0].name };
          }
          return prev;
        });
      }
    } catch (error) {
      console.error("Error fetching colleges:", error);
    } finally {
      setIsLoadingColleges(false);
    }
  }, []);

  useEffect(() => {
    void loadColleges();
  }, [loadColleges]);

  useEffect(() => {
    if (isReview) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/checkout/founding-availability");
        const json = (await res.json().catch(() => ({}))) as {
          available?: boolean;
          remaining?: number;
        };
        if (cancelled) return;
        setFoundingOffer({
          available: json.available === true,
          remaining: typeof json.remaining === "number" ? json.remaining : 0,
        });
      } catch {
        if (!cancelled) setFoundingOffer({ available: false, remaining: 0 });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isReview]);

  useEffect(() => {
    if (isReview) return;
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("checkout_canceled") === "1") {
      setSubmitError("Checkout was canceled. You can try again.");
      window.history.replaceState({}, "", "/signup");
      return;
    }

    const sessionId = params.get("checkout_session_id")?.trim();
    if (!sessionId?.startsWith("cs_")) return;
    if (verifiedSessionRef.current === sessionId) return;

    let cancelled = false;
    setVerifyCheckoutLoading(true);

    (async () => {
      const verifyOnce = async () => {
        const res = await fetch("/api/checkout/verify-return", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId }),
        });
        const json = (await res.json().catch(() => ({}))) as {
          email?: string;
          plan?: string;
          subscriptionStatus?: string;
          error?: string;
          code?: string;
          retryable?: boolean;
        };
        return { res, json };
      };

      try {
        let res: Response | null = null;
        let json: Awaited<ReturnType<typeof verifyOnce>>["json"] = {};
        const maxAttempts = 5;
        for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
          ({ res, json } = await verifyOnce());
          if (cancelled) return;
          if (res.ok) break;
          const shouldRetry =
            json.retryable === true ||
            json.code === "payment_not_complete" ||
            json.code === "missing_customer" ||
            json.code === "missing_email";
          if (!shouldRetry || attempt >= maxAttempts - 1) break;
          await new Promise((resolve) => window.setTimeout(resolve, 800 * (attempt + 1)));
        }

        if (cancelled) return;
        if (!res?.ok) {
          const code = json.code;
          const actionable =
            code === "founding_full"
              ? "Founding spots are full. You can still join after the license verification fee, or choose Premium."
              : code === "missing_email"
                ? "Checkout finished without an email. Start founding access again and enter your email on the Stripe page. No card is required."
                : code === "payment_not_complete"
                  ? "Founding access is not confirmed yet. Wait a moment and refresh, or start it again. No card is required."
                  : code === "missing_customer"
                    ? "We could not attach this founding signup to a customer. Start founding access again. No card is required."
                    : json.error ||
                      "Could not verify founding access. Start again, or contact support if this keeps happening.";
          setSubmitError(actionable);
          window.history.replaceState({}, "", "/signup");
          return;
        }
        verifiedSessionRef.current = sessionId;
        const plan: SignupPlan =
          json.plan === "founding"
            ? "founding"
            : json.plan === "free"
              ? "free"
              : json.plan === "annual"
                ? "annual"
                : "monthly";
        setPaidCheckoutInfo({
          email: json.email || "",
          plan,
          subscriptionStatus: json.subscriptionStatus || "active",
        });
        setFormData((prev) => ({
          ...prev,
          email: (json.email || "").trim(),
          signupPlan: plan,
        }));
        setStep(2);
        window.history.replaceState({}, "", "/signup");
      } catch {
        if (!cancelled) {
          setSubmitError("Could not verify checkout. Please try again.");
          window.history.replaceState({}, "", "/signup");
        }
      } finally {
        if (!cancelled) setVerifyCheckoutLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isReview]);

  const handleInputChange = (field: string, value: string) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
  };

  const handleTextFieldChange =
    (field: string) => (e: React.ChangeEvent<HTMLInputElement>) => {
      handleInputChange(field, e.target.value);
    };

  const handleTextAreaChange =
    (field: string) => (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      handleInputChange(field, e.target.value);
    };

  const writeBio = async () => {
    setBioBusy(true);
    setBioStatus(null);
    try {
      const current = formDataRef.current;
      const res = await fetch("/api/bio/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          firstName: current.firstName,
          lastName: current.lastName,
          college: current.college,
          graduationYear: current.graduationYear,
          clinicName: current.clinicName,
          city: current.city,
          state: current.state,
          modalities: current.modalities,
          focusAreas: current.focusAreas,
          businessModel: current.businessModel,
          certifications: current.certifications,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        bio?: string;
        error?: string;
        warning?: string;
        source?: string;
      };
      if (!res.ok || !json.bio?.trim()) {
        setBioStatus(json.error || "Could not write a bio. You can type one and continue.");
        return;
      }
      handleInputChange("bio", json.bio.trim());
      setBioStatus(
        json.warning ||
          (json.source === "model"
            ? "Bio written. Edit it before you continue."
            : "Drafted from the details you entered. Edit it before you continue."),
      );
    } catch {
      setBioStatus("Could not write a bio. You can type one and continue.");
    } finally {
      setBioBusy(false);
    }
  };

  const handleCheckboxChange = (
    category: "modalities" | "focusAreas" | "insurances",
    value: string,
  ) => {
    setFormData((prev) => {
      const currentArray = prev[category];
      const newArray = currentArray.includes(value)
        ? currentArray.filter((item) => item !== value)
        : [...currentArray, value];
      return { ...prev, [category]: newArray };
    });
  };

  const armReviewSignup = async (plan: SignupPlan) => {
    setCheckoutStartLoading(true);
    setSubmitError(null);
    try {
      const token = window.location.pathname.split("/").filter(Boolean)[1] ?? "";
      const res = await fetch("/api/review-signup/arm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, plan }),
      });
      if (!res.ok) {
        setSubmitError("This review link is not active.");
        return;
      }
      setFormData((prev) => ({ ...prev, signupPlan: plan }));
      setReviewReady(true);
      setStep(2);
    } catch {
      setSubmitError("Could not start the review signup.");
    } finally {
      setCheckoutStartLoading(false);
    }
  };

  const startGuestCheckout = async (plan: SignupPlan) => {
    if (isReview) {
      await armReviewSignup(plan);
      return;
    }
    setCheckoutStartLoading(true);
    setSubmitError(null);
    setFormData((prev) => ({ ...prev, signupPlan: plan }));
    try {
      const res = await fetch("/api/checkout/guest-session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        url?: string;
        error?: string;
        code?: string;
      };
      if (!res.ok || !json.url) {
        if (json.code === "founding_full") {
          setFoundingOffer({ available: false, remaining: 0 });
        }
        setSubmitError(json.error || "Could not start checkout.");
        return;
      }
      window.location.href = json.url;
    } catch {
      setSubmitError("Could not start checkout.");
    } finally {
      setCheckoutStartLoading(false);
    }
  };

  const handleStartFree = () => {
    void startGuestCheckout("free");
  };

  const validateAccountStep = (): string | null => {
    if (!formData.firstName || !formData.lastName || !formData.password) {
      return "Please complete first name, last name, and password.";
    }
    if (formData.password.length < 6) {
      return "Password must be at least 6 characters long.";
    }
    const email = formData.email.trim();
    if (!email) return "Email is required.";
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      return "Please enter a valid email address.";
    }
    if (
      paidCheckoutInfo &&
      email.toLowerCase() !== paidCheckoutInfo.email.toLowerCase()
    ) {
      return "Email must match the address used at checkout.";
    }
    return null;
  };

  const validateProfessionalStep = (): string | null => {
    if (!formData.licenseNumber?.trim()) {
      return "License number is required.";
    }
    return null;
  };

  const validateAllForSubmit = (): string | null => {
    const a = validateAccountStep();
    if (a) return a;
    const p = validateProfessionalStep();
    if (p) return p;
    return null;
  };

  const handleNext = () => {
    setSubmitError(null);
    if (step === 2) {
      const err = validateAccountStep();
      if (err) {
        setSubmitError(err);
        return;
      }
      setStep(3);
      return;
    }
    if (step === 3) {
      const err = validateProfessionalStep();
      if (err) {
        setSubmitError(err);
        return;
      }
      setStep(4);
      return;
    }
    if (step < 5) setStep(step + 1);
  };

  const handleBack = () => {
    if (step > 1) setStep(step - 1);
  };

  const submitFinal = async () => {
    const err = validateAllForSubmit();
    if (err) {
      setSubmitError(err);
      return;
    }

    if (isReview && !reviewReady) {
      setSubmitError("Choose a membership on step 1 before continuing.");
      setStep(1);
      return;
    }

    if (!isReview && !paidCheckoutInfo) {
      setSubmitError(
        "Complete the license verification checkout on step 1 before continuing.",
      );
      setStep(1);
      return;
    }

    setFinalSubmitLoading(true);
    setSubmitError(null);
    setNeedsEmailVerify(false);

    try {
      const payload = { ...formDataRef.current };
      const { signupPlan: _, ...signupFields } = payload;
      const result = await signUpChiropractor({
        ...(signupFields as SignUpData),
        markReadyForReview: true,
      });

      if (!result.success) {
        setSubmitError(result.error || "Failed to create account.");
        return;
      }

      const session = await resolveBrowserSession(supabase);

      if (isReview && session?.access_token) {
        const grantRes = await fetch("/api/review-signup/grant", {
          method: "POST",
          headers: { Authorization: `Bearer ${session.access_token}` },
        });
        if (!grantRes.ok && grantRes.status !== 204) {
          const gj = (await grantRes.json().catch(() => ({}))) as {
            error?: string;
          };
          setSubmitError(
            gj.error ||
              "Account created, but review access could not be applied. Sign in and open your account to finish.",
          );
          setTimeout(() => router.push("/account"), 4000);
          return;
        }
      }

      if (!isReview && session?.access_token) {
        const linkRes = await fetch("/api/signup/link-stripe-checkout", {
          method: "POST",
          headers: { Authorization: `Bearer ${session.access_token}` },
        });
        if (!linkRes.ok) {
          const lj = (await linkRes.json().catch(() => ({}))) as {
            error?: string;
          };
          setSubmitError(
            lj.error ||
              "Account created but billing could not be linked. Use Membership in your account to fix billing, or contact support.",
          );
          setTimeout(() => router.push("/account"), 4000);
          return;
        }
      }

      if (!session?.access_token) {
        setNeedsEmailVerify(true);
        setSubmitSuccess(true);
        return;
      }

      setSubmitSuccess(true);
    } catch (e: unknown) {
      setSubmitError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setFinalSubmitLoading(false);
    }
  };

  const sendFriendInvite = async () => {
    const email = inviteEmail.trim();
    if (!email) {
      setInviteError("Enter an email address.");
      return;
    }

    setInviteLoading(true);
    setInviteError(null);
    setInviteSentTo(null);

    try {
      const session = await resolveBrowserSession(supabase);
      if (!session?.access_token) {
        setInviteError("Sign in to send invites.");
        return;
      }

      const res = await fetch("/api/email/friend-invite", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setInviteError(body.error || "Could not send the invite.");
        return;
      }

      setInviteSentTo(email);
      setInviteEmail("");
    } catch (e: unknown) {
      setInviteError(
        e instanceof Error ? e.message : "Could not send the invite.",
      );
    } finally {
      setInviteLoading(false);
    }
  };

  const getWhyDetailText = () => {
    switch (step) {
      case 1:
        return "Select your membership to start building your profile.";
      case 2:
        return "Creating an account ensures secure access and personalized matching.";
      case 3:
        return "Granular data (like specific techniques) helps us reduce mismatched inquiries by 40%.";
      case 4:
        return "Detailed matching preferences ensure patients find exactly what they need.";
      case 5:
        return "Location data enables geo-search so patients can find nearby care.";
      default:
        return "";
    }
  };

  const membershipAsideFooter = (
    <div className={layoutStyles.signupAsideMembership}>
      <p className={layoutStyles.signupAsideMembershipLead}>
        <strong>
          {foundingOffer?.available
            ? "Founding access is free for life."
            : "Can't decide on a plan?"}
        </strong>
      </p>
      <p className={layoutStyles.signupAsideMembershipBody}>
        {foundingOffer?.available
          ? "No credit card. Premium, including referrals, is included for the first 1,000 chiropractors."
          : "Premium members receive up to 80% more leads than free members."}
      </p>
    </div>
  );

  return (
    <SignupSplitShell
      currentStep={step}
      steps={steps}
      headline={
        step === 1 ? (
          <>
            Select the membership
            <br />
            that&apos;s right for you.
          </>
        ) : (
          "Let's build your profile."
        )
      }
      subtext={
        step === 1
          ? "Select your membership to start building your profile."
          : "Completing this application allows our algorithms to match you with ideal patients."
      }
      whyDetail={getWhyDetailText()}
      asideFooter={step === 1 ? membershipAsideFooter : undefined}
    >
      {verifyCheckoutLoading && (
        <>
          <div
            className={`${layoutStyles.signupCard} ${layoutStyles.signupCardWide}`}
          >
            <div className={layoutStyles.signupWideBody}>
              <div
                className={layoutStyles.signupFormStack}
                style={{ alignItems: "center", textAlign: "center" }}
              >
                <p className={layoutStyles.signupFormSectionTitle}>
                  Verifying your payment…
                </p>
                <p
                  className={layoutStyles.signupFormSubtext}
                  style={{ margin: 0 }}
                >
                  One moment.
                </p>
              </div>
            </div>
          </div>
          <Link href="/" className={layoutStyles.signupBack}>
            Back to home
          </Link>
        </>
      )}

      {!verifyCheckoutLoading && step === 1 && (
        <div className={layoutStyles.signupMembershipMain}>
          <div className={layoutStyles.signupMembershipHeader}>
            <h1 className={layoutStyles.signupMainTitleSerif}>
              Create your account
            </h1>
            <p className={layoutStyles.signupMainSubtitle}>
              Are you a chiropractor or patient?
            </p>
            <div
              className={layoutStyles.signupMembershipRoleTabs}
              role="tablist"
              aria-label="Account type"
            >
              <button
                type="button"
                role="tab"
                aria-selected
                className={`${layoutStyles.signupMembershipRoleTab} ${layoutStyles.signupMembershipRoleTabActive}`}
              >
                Chiropractor
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={false}
                className={layoutStyles.signupMembershipRoleTab}
                onClick={() => router.push("/signup-patient")}
              >
                Patient
              </button>
            </div>
          </div>

          <div className={layoutStyles.signupMembershipCardColumn}>
            <div className={layoutStyles.signupCard}>
              <div className={layoutStyles.signupMembershipCardInner}>
                {paidCheckoutInfo && (
                  <div
                    className={`${layoutStyles.signupAlert} ${layoutStyles.signupAlertSuccess}`}
                  >
                    <CheckCircledIcon className={layoutStyles.signupAlertIcon} />
                    <span>
                      {paidCheckoutInfo.plan === "founding"
                        ? "Founding access confirmed. No card was charged. "
                        : paidCheckoutInfo.plan === "free"
                          ? `Verification fee paid (${paidCheckoutInfo.subscriptionStatus}). `
                          : `Payment received (${paidCheckoutInfo.plan} · ${paidCheckoutInfo.subscriptionStatus}). `}
                      Continue with your profile below.
                    </span>
                  </div>
                )}

                {isReview && (
                  <div
                    className={`${layoutStyles.signupAlert} ${layoutStyles.signupAlertInfo}`}
                  >
                    <InfoCircledIcon className={layoutStyles.signupAlertIcon} />
                    <span>
                      Private review signup. Choosing a plan does not charge
                      Stripe. Premium plans are comped for one year, and the
                      license verification fee is waived.
                    </span>
                  </div>
                )}

                {submitError && (
                  <div
                    className={`${layoutStyles.signupAlert} ${layoutStyles.signupAlertError}`}
                  >
                    <InfoCircledIcon className={layoutStyles.signupAlertIcon} />
                    <span>{submitError}</span>
                  </div>
                )}

                {!paidCheckoutInfo && foundingOffer === null && (
                  <p className={layoutStyles.signupFormSubtext} style={{ margin: 0 }}>
                    Checking founding spots…
                  </p>
                )}

                {!paidCheckoutInfo && foundingOffer?.available && (
                  <>
                    <div className={layoutStyles.signupMembershipPlanBody}>
                      <div className={layoutStyles.signupMembershipPriceWrap}>
                        <span className={layoutStyles.signupMembershipPriceAmount}>
                          Free for life
                        </span>
                        <span className={layoutStyles.signupMembershipPriceNote}>
                          {foundingOffer.remaining.toLocaleString()} of 1,000 spots left
                        </span>
                      </div>
                      <div className={layoutStyles.signupMembershipFeatures}>
                        <p className={layoutStyles.signupMembershipFeaturesHeading}>
                          Founding member
                        </p>
                        <ul
                          className={layoutStyles.signupMembershipFeaturesList}
                          aria-label="Founding member benefits"
                        >
                          {[
                            "Premium access, including referrals",
                            "License verification fee waived",
                            "Trusted Referrer badge",
                            "No credit card",
                          ].map((label) => (
                            <li key={label} className={layoutStyles.signupMembershipFeatureRow}>
                              <CheckIcon
                                className={layoutStyles.signupMembershipFeatureCheck}
                                aria-hidden
                              />
                              <span>{label}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    </div>
                    <button
                      type="button"
                      className={layoutStyles.signupSubmit}
                      disabled={checkoutStartLoading}
                      onClick={() => void startGuestCheckout("founding")}
                    >
                      {checkoutStartLoading ? "Continuing…" : "Claim founding access"}
                    </button>
                  </>
                )}

                {!paidCheckoutInfo && foundingOffer && !foundingOffer.available && (
                  <>
                    <div
                      className={layoutStyles.signupPlanSegment}
                      role="group"
                      aria-label="Billing period"
                    >
                      <button
                        type="button"
                        className={`${layoutStyles.signupPlanSegmentBtn} ${
                          step1Billing === "monthly"
                            ? layoutStyles.signupPlanSegmentBtnActive
                            : layoutStyles.signupPlanSegmentBtnInactive
                        }`}
                        onClick={() => setStep1Billing("monthly")}
                      >
                        Monthly
                      </button>
                      <button
                        type="button"
                        className={`${layoutStyles.signupPlanSegmentBtn} ${
                          step1Billing === "annual"
                            ? layoutStyles.signupPlanSegmentBtnActive
                            : layoutStyles.signupPlanSegmentBtnInactive
                        }`}
                        onClick={() => setStep1Billing("annual")}
                      >
                        Annual (Save 20%)
                      </button>
                    </div>

                    <div className={layoutStyles.signupMembershipPlanBody}>
                      <div className={layoutStyles.signupMembershipPriceWrap}>
                        <span
                          className={layoutStyles.signupMembershipPriceAmount}
                        >
                          {CHIRO_PLAN_DISPLAY[step1Billing].priceLine}
                        </span>
                        <span
                          className={layoutStyles.signupMembershipPriceNote}
                        >
                          {CHIRO_PLAN_DISPLAY[step1Billing].billingNote}
                        </span>
                      </div>
                      <div className={layoutStyles.signupMembershipFeatures}>
                        <p
                          className={
                            layoutStyles.signupMembershipFeaturesHeading
                          }
                        >
                          Membership Features
                        </p>
                        <ul
                          className={layoutStyles.signupMembershipFeaturesList}
                          aria-label="Membership features"
                        >
                          {CHIRO_MEMBERSHIP_FEATURES.map((label) => (
                            <li
                              key={label}
                              className={
                                layoutStyles.signupMembershipFeatureRow
                              }
                            >
                              <CheckIcon
                                className={
                                  layoutStyles.signupMembershipFeatureCheck
                                }
                                aria-hidden
                              />
                              <span>{label}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    </div>

                    <button
                      type="button"
                      className={layoutStyles.signupSubmit}
                      disabled={checkoutStartLoading}
                      onClick={() => void startGuestCheckout(step1Billing)}
                    >
                      {checkoutStartLoading
                        ? isReview
                          ? "Continuing…"
                          : "Redirecting to Stripe…"
                        : isReview
                          ? "Continue without payment"
                          : "Proceed to payment"}
                    </button>
                  </>
                )}
              </div>
            </div>

            <div
              className={`${layoutStyles.signupMembershipFooterLinks} ${layoutStyles.signupMembershipFooterBelowCard}`}
            >
              {foundingOffer?.available ? null : (
                <button
                  type="button"
                  className={layoutStyles.signupMembershipMutedButton}
                  disabled={checkoutStartLoading || foundingOffer === null}
                  onClick={handleStartFree}
                >
                  {checkoutStartLoading
                    ? isReview
                      ? "Continuing…"
                      : "Redirecting to Stripe…"
                    : isReview
                      ? "Free profile — no verification fee"
                      : "Free profile — verify license ($50)"}
                </button>
              )}
              <Link href="/" className={layoutStyles.signupMembershipBlueLink}>
                Back to home
              </Link>
            </div>
          </div>
        </div>
      )}

      {!verifyCheckoutLoading && step >= 2 && (
        <>
          <h1 className={layoutStyles.signupTitle}>Create your account</h1>
          <div
            className={`${layoutStyles.signupCard} ${layoutStyles.signupCardWide}`}
          >
            <div className={layoutStyles.signupWideBody}>
              {submitSuccess && needsEmailVerify && (
                <div
                  className={`${layoutStyles.signupAlert} ${layoutStyles.signupAlertInfo}`}
                >
                  <InfoCircledIcon className={layoutStyles.signupAlertIcon} />
                  <span>
                    Check your email to confirm your address. The link expires in
                    7 days. Then{" "}
                    <Link
                      href="/signin"
                      className={layoutStyles.signupInlineLink}
                    >
                      sign in
                    </Link>{" "}
                    to open your dashboard.
                  </span>
                </div>
              )}

              {submitSuccess && !needsEmailVerify && (
                <div className={layoutStyles.signupFormStack}>
                  <div
                    className={`${layoutStyles.signupAlert} ${layoutStyles.signupAlertSuccess}`}
                  >
                    <CheckCircledIcon
                      className={layoutStyles.signupAlertIcon}
                    />
                    <span>You&apos;re in. Account created successfully.</span>
                  </div>

                  <h2 className={layoutStyles.signupFormSectionTitle}>
                    Know another chiropractor who should join Movyn?
                  </h2>
                  <p className={layoutStyles.signupFormSubtext}>
                    Send them an invite. We&apos;ll email a signup link that says
                    you invited them.
                  </p>

                  <div className={layoutStyles.signupFields}>
                    <div className={layoutStyles.signupField}>
                      <label
                        className={layoutStyles.signupLabel}
                        htmlFor="signup-friend-invite-email"
                      >
                        Friend&apos;s email
                      </label>
                      <input
                        id="signup-friend-invite-email"
                        type="email"
                        className={layoutStyles.signupInput}
                        value={inviteEmail}
                        onChange={(e) => {
                          setInviteEmail(e.target.value);
                          setInviteError(null);
                        }}
                        placeholder="colleague@clinic.com"
                        autoComplete="email"
                        disabled={inviteLoading}
                      />
                    </div>
                  </div>

                  {inviteSentTo && (
                    <div
                      className={`${layoutStyles.signupAlert} ${layoutStyles.signupAlertSuccess}`}
                    >
                      <CheckCircledIcon
                        className={layoutStyles.signupAlertIcon}
                      />
                      <span>Invite sent to {inviteSentTo}.</span>
                    </div>
                  )}

                  {inviteError && (
                    <div
                      className={`${layoutStyles.signupAlert} ${layoutStyles.signupAlertError}`}
                    >
                      <InfoCircledIcon
                        className={layoutStyles.signupAlertIcon}
                      />
                      <span>{inviteError}</span>
                    </div>
                  )}

                  <div className={layoutStyles.signupFormActions}>
                    <button
                      type="button"
                      className={layoutStyles.signupButtonGhost}
                      onClick={() => router.push("/account")}
                    >
                      Skip for now
                    </button>
                    <button
                      type="button"
                      className={layoutStyles.signupSubmit}
                      disabled={inviteLoading || !inviteEmail.trim()}
                      onClick={() => void sendFriendInvite()}
                    >
                      {inviteLoading ? "Sending…" : "Send invite"}
                    </button>
                  </div>

                  {inviteSentTo && (
                    <button
                      type="button"
                      className={layoutStyles.signupSubmit}
                      onClick={() => router.push("/account")}
                    >
                      Continue to account
                    </button>
                  )}
                </div>
              )}

              {submitError && !submitSuccess && (
                <div
                  className={`${layoutStyles.signupAlert} ${layoutStyles.signupAlertError}`}
                >
                  <InfoCircledIcon className={layoutStyles.signupAlertIcon} />
                  <span>{submitError}</span>
                </div>
              )}

              {step === 2 && !submitSuccess && (
                <div className={layoutStyles.signupFormStack}>
                  <h2 className={layoutStyles.signupFormSectionTitle}>
                    Account
                  </h2>
                  {isReview && reviewReady && (
                    <div
                      className={`${layoutStyles.signupAlert} ${layoutStyles.signupAlertInfo}`}
                    >
                      <InfoCircledIcon
                        className={layoutStyles.signupAlertIcon}
                      />
                      <span>
                        {formData.signupPlan === "free"
                          ? "Free review profile. No Stripe charge."
                          : `Comped ${formData.signupPlan} review membership. No Stripe charge.`}
                      </span>
                    </div>
                  )}
                  {paidCheckoutInfo && (
                    <div
                      className={`${layoutStyles.signupAlert} ${layoutStyles.signupAlertInfo}`}
                    >
                      <InfoCircledIcon
                        className={layoutStyles.signupAlertIcon}
                      />
                      <span>
                        {paidCheckoutInfo.plan === "founding"
                          ? `Founding access confirmed as ${paidCheckoutInfo.email}. No card was charged.`
                          : paidCheckoutInfo.plan === "free"
                            ? `Verified checkout as ${paidCheckoutInfo.email}.`
                            : `Subscribed as ${paidCheckoutInfo.email}.`}{" "}
                        Use the same email below.
                      </span>
                    </div>
                  )}
                  <div className={layoutStyles.signupFields}>
                    <div className={layoutStyles.signupField}>
                      <label
                        className={layoutStyles.signupLabel}
                        htmlFor="signup-chiro-first"
                      >
                        First name
                      </label>
                      <input
                        id="signup-chiro-first"
                        className={layoutStyles.signupInput}
                        value={formData.firstName}
                        onChange={handleTextFieldChange("firstName")}
                        placeholder="John"
                        autoComplete="given-name"
                      />
                    </div>
                    <div className={layoutStyles.signupField}>
                      <label
                        className={layoutStyles.signupLabel}
                        htmlFor="signup-chiro-last"
                      >
                        Last name
                      </label>
                      <input
                        id="signup-chiro-last"
                        className={layoutStyles.signupInput}
                        value={formData.lastName}
                        onChange={handleTextFieldChange("lastName")}
                        placeholder="Doe"
                        autoComplete="family-name"
                      />
                    </div>
                    <div className={layoutStyles.signupField}>
                      <label
                        className={layoutStyles.signupLabel}
                        htmlFor="signup-chiro-email"
                      >
                        Email
                      </label>
                      <input
                        id="signup-chiro-email"
                        className={layoutStyles.signupInput}
                        type="email"
                        value={formData.email}
                        onChange={handleTextFieldChange("email")}
                        readOnly={!!paidCheckoutInfo}
                        placeholder="email@example.com"
                        autoComplete="email"
                      />
                    </div>
                    <div className={layoutStyles.signupField}>
                      <label
                        className={layoutStyles.signupLabel}
                        htmlFor="signup-chiro-password"
                      >
                        Password
                      </label>
                      <input
                        id="signup-chiro-password"
                        className={layoutStyles.signupInput}
                        type="password"
                        value={formData.password}
                        onChange={handleTextFieldChange("password")}
                        placeholder="At least 6 characters"
                        autoComplete="new-password"
                      />
                    </div>
                  </div>
                  <div className={layoutStyles.signupFormActions}>
                    <button
                      type="button"
                      className={layoutStyles.signupButtonGhost}
                      onClick={handleBack}
                    >
                      Back
                    </button>
                    <button
                      type="button"
                      className={layoutStyles.signupSubmit}
                      onClick={handleNext}
                    >
                      Next step
                    </button>
                  </div>
                  <p className={layoutStyles.signupFooterNote}>
                    Already have an account?{" "}
                    <Link
                      href="/signin"
                      className={layoutStyles.signupInlineLink}
                    >
                      Sign in
                    </Link>
                  </p>
                </div>
              )}

              {step === 3 && !submitSuccess && (
                <div className={layoutStyles.signupFormStack}>
                  <h2 className={layoutStyles.signupFormSectionTitle}>
                    Professional Details
                  </h2>
                  <div className={layoutStyles.signupFields}>
                    <div className={layoutStyles.signupField}>
                      <label
                        className={layoutStyles.signupLabel}
                        htmlFor="signup-chiro-college"
                      >
                        Chiropractic College
                      </label>
                      {isLoadingColleges ? (
                        <input
                          id="signup-chiro-college"
                          className={layoutStyles.signupInput}
                          disabled
                          placeholder="Loading colleges..."
                        />
                      ) : (
                        <>
                          <select
                            id="signup-chiro-college"
                            className={layoutStyles.signupSelect}
                            value={formData.college}
                            onChange={(e) =>
                              handleInputChange("college", e.target.value)
                            }
                            disabled={colleges.length === 0}
                          >
                            {colleges.length > 0 ? (
                              colleges.map((college) => (
                                <option key={college.id} value={college.name}>
                                  {college.name}
                                  {college.state ? ` (${college.state})` : ""}
                                </option>
                              ))
                            ) : (
                              <option value="">No colleges available</option>
                            )}
                          </select>
                          {colleges.length === 0 && (
                            <button
                              type="button"
                              className={layoutStyles.signupButtonOutline}
                              onClick={() => void loadColleges()}
                            >
                              Retry loading colleges
                            </button>
                          )}
                        </>
                      )}
                    </div>
                    <div className={layoutStyles.signupField}>
                      <label
                        className={layoutStyles.signupLabel}
                        htmlFor="signup-chiro-grad-year"
                      >
                        Graduation Year
                      </label>
                      <input
                        id="signup-chiro-grad-year"
                        className={layoutStyles.signupInput}
                        type="number"
                        value={formData.graduationYear}
                        onChange={handleTextFieldChange("graduationYear")}
                        placeholder="2020"
                      />
                    </div>
                    <div className={layoutStyles.signupField}>
                      <label
                        className={layoutStyles.signupLabel}
                        htmlFor="signup-chiro-license"
                      >
                        License number{" "}
                        <span style={{ color: "#dc2626" }}>*</span>
                      </label>
                      <input
                        id="signup-chiro-license"
                        className={layoutStyles.signupInput}
                        value={formData.licenseNumber}
                        onChange={handleTextFieldChange("licenseNumber")}
                        placeholder="DC12345"
                      />
                    </div>
                    <div className={layoutStyles.signupField}>
                      <div className={layoutStyles.signupFieldRowHeader}>
                        <label
                          className={layoutStyles.signupLabel}
                          htmlFor="signup-chiro-bio"
                        >
                          Professional Bio
                        </label>
                        <button
                          type="button"
                          className={layoutStyles.signupButtonLink}
                          onClick={() => void writeBio()}
                          disabled={bioBusy}
                        >
                          <MagicWandIcon width={12} height={12} aria-hidden />
                          {bioBusy ? "Writing…" : "Auto-Write Bio"}
                        </button>
                      </div>
                      <textarea
                        id="signup-chiro-bio"
                        className={layoutStyles.signupTextarea}
                        value={formData.bio}
                        onChange={handleTextAreaChange("bio")}
                        placeholder="Tell patients about your approach."
                        rows={5}
                      />
                      {bioStatus ? (
                        <p className={layoutStyles.signupFormSubtext} role="status">
                          {bioStatus}
                        </p>
                      ) : null}
                    </div>
                    <div className={layoutStyles.signupField}>
                      <label
                        className={layoutStyles.signupLabel}
                        htmlFor="signup-chiro-certifications"
                      >
                        Certifications{" "}
                        <span style={{ color: "#6b6560" }}>(optional)</span>
                      </label>
                      <input
                        id="signup-chiro-certifications"
                        className={layoutStyles.signupInput}
                        value={formData.certifications}
                        onChange={handleTextFieldChange("certifications")}
                        placeholder="Webster, dry needling, CCSP…"
                      />
                    </div>
                  </div>
                  <div className={layoutStyles.signupFormActions}>
                    <button
                      type="button"
                      className={layoutStyles.signupButtonGhost}
                      onClick={handleBack}
                    >
                      Back
                    </button>
                    <button
                      type="button"
                      className={layoutStyles.signupSubmit}
                      onClick={handleNext}
                    >
                      Next step
                    </button>
                  </div>
                </div>
              )}

              {step === 4 && !submitSuccess && (
                <div className={layoutStyles.signupFormStack}>
                  <div>
                    <h2 className={layoutStyles.signupFormSectionTitle}>
                      Help Patients Find You
                    </h2>
                    <p className={layoutStyles.signupFormSubtext}>
                      Select all that apply. This helps patients match with your
                      practice.
                    </p>
                  </div>

                  <div
                    className={layoutStyles.signupFormTabs}
                    role="tablist"
                    aria-label="Matching categories"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={matchTab === "modalities"}
                      className={`${layoutStyles.signupFormTab} ${matchTab === "modalities" ? layoutStyles.signupFormTabActive : ""}`}
                      onClick={() => setMatchTab("modalities")}
                    >
                      Techniques &amp; Modalities
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={matchTab === "focus"}
                      className={`${layoutStyles.signupFormTab} ${matchTab === "focus" ? layoutStyles.signupFormTabActive : ""}`}
                      onClick={() => setMatchTab("focus")}
                    >
                      Focus Areas
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={matchTab === "insurance"}
                      className={`${layoutStyles.signupFormTab} ${matchTab === "insurance" ? layoutStyles.signupFormTabActive : ""}`}
                      onClick={() => setMatchTab("insurance")}
                    >
                      Insurance &amp; Payment
                    </button>
                  </div>

                  <div className={layoutStyles.signupFormTabPanel}>
                    {matchTab === "modalities" && (
                      <div className={layoutStyles.signupFormStack}>
                        <div className={layoutStyles.signupGrid2}>
                          {MODALITY_OPTIONS.map((modality) => (
                            <label
                              key={modality}
                              className={layoutStyles.signupCheckRow}
                            >
                              <input
                                type="checkbox"
                                checked={formData.modalities.includes(modality)}
                                onChange={() =>
                                  handleCheckboxChange("modalities", modality)
                                }
                              />
                              <span>{modality}</span>
                            </label>
                          ))}
                        </div>
                        <div className={layoutStyles.signupField}>
                          <label
                            className={layoutStyles.signupLabel}
                            htmlFor="signup-chiro-other-modality"
                          >
                            Other technique
                          </label>
                          <input
                            id="signup-chiro-other-modality"
                            className={layoutStyles.signupInput}
                            value={formData.otherModality}
                            onChange={handleTextFieldChange("otherModality")}
                            placeholder="Something not listed"
                          />
                        </div>
                      </div>
                    )}

                    {matchTab === "focus" && (
                      <div className={layoutStyles.signupFormStack}>
                        <div className={layoutStyles.signupGrid2}>
                          {FOCUS_AREA_OPTIONS.map((area) => (
                            <label
                              key={area}
                              className={layoutStyles.signupCheckRow}
                            >
                              <input
                                type="checkbox"
                                checked={formData.focusAreas.includes(area)}
                                onChange={() =>
                                  handleCheckboxChange("focusAreas", area)
                                }
                              />
                              <span>{area}</span>
                            </label>
                          ))}
                        </div>
                        <div className={layoutStyles.signupField}>
                          <label
                            className={layoutStyles.signupLabel}
                            htmlFor="signup-chiro-other-focus"
                          >
                            Other focus area
                          </label>
                          <input
                            id="signup-chiro-other-focus"
                            className={layoutStyles.signupInput}
                            value={formData.otherFocus}
                            onChange={handleTextFieldChange("otherFocus")}
                            placeholder="Something not listed"
                          />
                        </div>
                      </div>
                    )}

                    {matchTab === "insurance" && (
                      <div className={layoutStyles.signupFormStack}>
                        <div className={layoutStyles.signupField}>
                          <p className={layoutStyles.signupLabel}>
                            What is your primary business model?
                          </p>
                          <div className={layoutStyles.signupRadioStack}>
                            <label className={layoutStyles.signupCheckRow}>
                              <input
                                type="radio"
                                name="chiro-business-model"
                                value="cash"
                                checked={formData.businessModel === "cash"}
                                onChange={() =>
                                  handleInputChange("businessModel", "cash")
                                }
                              />
                              <span>Cash-Based</span>
                            </label>
                            <label className={layoutStyles.signupCheckRow}>
                              <input
                                type="radio"
                                name="chiro-business-model"
                                value="insurance"
                                checked={formData.businessModel === "insurance"}
                                onChange={() =>
                                  handleInputChange(
                                    "businessModel",
                                    "insurance",
                                  )
                                }
                              />
                              <span>Insurance-Based</span>
                            </label>
                            <label className={layoutStyles.signupCheckRow}>
                              <input
                                type="radio"
                                name="chiro-business-model"
                                value="hybrid"
                                checked={formData.businessModel === "hybrid"}
                                onChange={() =>
                                  handleInputChange("businessModel", "hybrid")
                                }
                              />
                              <span>Hybrid (Cash + Insurance)</span>
                            </label>
                          </div>
                        </div>
                        <div className={layoutStyles.signupField}>
                          <p className={layoutStyles.signupLabel}>
                            Which insurances do you accept?
                          </p>
                          <div className={layoutStyles.signupGrid2}>
                            {CHIRO_INSURANCE_OPTIONS.map((insurance) => (
                              <label
                                key={insurance}
                                className={layoutStyles.signupCheckRow}
                              >
                                <input
                                  type="checkbox"
                                  checked={formData.insurances.includes(
                                    insurance,
                                  )}
                                  onChange={() =>
                                    handleCheckboxChange(
                                      "insurances",
                                      insurance,
                                    )
                                  }
                                />
                                <span>{insurance}</span>
                              </label>
                            ))}
                          </div>
                          <div className={layoutStyles.signupField}>
                            <label
                              className={layoutStyles.signupLabel}
                              htmlFor="signup-chiro-other-insurance"
                            >
                              Other insurance or payment option
                            </label>
                            <input
                              id="signup-chiro-other-insurance"
                              className={layoutStyles.signupInput}
                              value={formData.otherInsurance}
                              onChange={handleTextFieldChange("otherInsurance")}
                              placeholder="Type a plan that is not listed"
                            />
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className={layoutStyles.signupFormActions}>
                    <button
                      type="button"
                      className={layoutStyles.signupButtonGhost}
                      onClick={handleBack}
                    >
                      Back
                    </button>
                    <button
                      type="button"
                      className={layoutStyles.signupSubmit}
                      onClick={handleNext}
                    >
                      Next step
                    </button>
                  </div>
                </div>
              )}

              {step === 5 && !submitSuccess && (
                <div className={layoutStyles.signupFormStack}>
                  <h2 className={layoutStyles.signupFormSectionTitle}>
                    Where do you practice?
                  </h2>
                  <div className={layoutStyles.signupFields}>
                    <div className={layoutStyles.signupField}>
                      <label
                        className={layoutStyles.signupLabel}
                        htmlFor="signup-chiro-clinic"
                      >
                        Clinic Name
                      </label>
                      <input
                        id="signup-chiro-clinic"
                        className={layoutStyles.signupInput}
                        value={formData.clinicName}
                        onChange={handleTextFieldChange("clinicName")}
                        placeholder="Wellness Chiropractic"
                      />
                    </div>
                    <div className={layoutStyles.signupField}>
                      <label
                        className={layoutStyles.signupLabel}
                        htmlFor="signup-chiro-address"
                      >
                        Street Address
                      </label>
                      <input
                        id="signup-chiro-address"
                        className={layoutStyles.signupInput}
                        value={formData.address}
                        onChange={handleTextFieldChange("address")}
                        placeholder="123 Main St"
                      />
                    </div>
                    <div className={layoutStyles.signupGrid3}>
                      <div className={layoutStyles.signupField}>
                        <label
                          className={layoutStyles.signupLabel}
                          htmlFor="signup-chiro-city"
                        >
                          City
                        </label>
                        <input
                          id="signup-chiro-city"
                          className={layoutStyles.signupInput}
                          value={formData.city}
                          onChange={handleTextFieldChange("city")}
                          placeholder="City"
                        />
                      </div>
                      <div className={layoutStyles.signupField}>
                        <label
                          className={layoutStyles.signupLabel}
                          htmlFor="signup-chiro-state"
                        >
                          State
                        </label>
                        <input
                          id="signup-chiro-state"
                          className={layoutStyles.signupInput}
                          value={formData.state}
                          onChange={handleTextFieldChange("state")}
                          placeholder="State"
                        />
                      </div>
                      <div className={layoutStyles.signupField}>
                        <label
                          className={layoutStyles.signupLabel}
                          htmlFor="signup-chiro-zip"
                        >
                          Zip Code
                        </label>
                        <input
                          id="signup-chiro-zip"
                          className={layoutStyles.signupInput}
                          value={formData.zip}
                          onChange={handleTextFieldChange("zip")}
                          placeholder="12345"
                        />
                      </div>
                    </div>
                    <div className={layoutStyles.signupField}>
                      <label
                        className={layoutStyles.signupLabel}
                        htmlFor="signup-chiro-phone"
                      >
                        Practice phone
                      </label>
                      <input
                        id="signup-chiro-phone"
                        className={layoutStyles.signupInput}
                        value={formData.phone}
                        onChange={handleTextFieldChange("phone")}
                        placeholder="(555) 555-0100"
                        autoComplete="tel"
                      />
                    </div>
                    <div className={layoutStyles.signupField}>
                      <label
                        className={layoutStyles.signupLabel}
                        htmlFor="signup-chiro-website"
                      >
                        Website
                      </label>
                      <div className={layoutStyles.signupInputWithIconWrap}>
                        <GlobeIcon
                          className={layoutStyles.signupFieldIconLeft}
                          aria-hidden
                        />
                        <input
                          id="signup-chiro-website"
                          className={`${layoutStyles.signupInput} ${layoutStyles.signupInputIconPad}`}
                          value={formData.website}
                          onChange={handleTextFieldChange("website")}
                          placeholder="https://yourclinic.com"
                        />
                      </div>
                    </div>
                    <div className={layoutStyles.signupField}>
                      <label
                        className={layoutStyles.signupLabel}
                        htmlFor="signup-chiro-insta"
                      >
                        Instagram Handle
                      </label>
                      <div className={layoutStyles.signupInputWithIconWrap}>
                        <InstagramLogoIcon
                          className={layoutStyles.signupFieldIconLeft}
                          aria-hidden
                        />
                        <input
                          id="signup-chiro-insta"
                          className={`${layoutStyles.signupInput} ${layoutStyles.signupInputIconPad}`}
                          value={formData.instagram}
                          onChange={handleTextFieldChange("instagram")}
                          placeholder="@yourclinic"
                        />
                      </div>
                    </div>
                  </div>

                  <div
                    className={`${layoutStyles.signupAlert} ${layoutStyles.signupAlertInfo}`}
                  >
                    <InfoCircledIcon className={layoutStyles.signupAlertIcon} />
                    <span>
                      Submitting sends your profile for license review. You can
                      still edit details later from your account.
                    </span>
                  </div>

                  <div className={layoutStyles.signupFormActions}>
                    <button
                      type="button"
                      className={layoutStyles.signupButtonGhost}
                      onClick={handleBack}
                    >
                      Back
                    </button>
                    <button
                      type="button"
                      className={layoutStyles.signupSubmit}
                      disabled={finalSubmitLoading}
                      onClick={() => void submitFinal()}
                    >
                      {finalSubmitLoading
                        ? "Working…"
                        : "Create account & submit for review"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          <Link href="/" className={layoutStyles.signupBack}>
            Back to home
          </Link>
        </>
      )}
    </SignupSplitShell>
  );
}

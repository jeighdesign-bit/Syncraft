"use client";

import CreditAmount from '@/components/CreditAmount';
import { memo, useState, useCallback, useEffect, useRef } from "react";
import { X, Wallet, CheckCircle, Package, Mail, ArrowRight, History, CreditCard, QrCode, Clock3, Download, Upload, CirclePlay, ChevronDown } from "lucide-react";
import { toast } from "@/components/Toast";
import { createClient } from "@/utils/supabase/client";
import { CREDIT_PLANS } from "@/lib/paymentPlans";
import { TEMPORARY_BANK_QR_ENABLED } from "@/lib/paymentMethods.mjs";
import { trackEvent } from "@/lib/analytics.mjs";
import { useQrExpiry } from "@/hooks/useQrExpiry";
import { qrExpiryTimestamp } from "@/lib/qrExpiry.mjs";
import PricingSection from "@/app/components/PricingSection";
import CreditHistory from "./CreditHistory";
import styles from "./TopUpModal.module.css";

const PLAN_LABELS = Object.fromEntries(
  Object.values(CREDIT_PLANS).map((p) => [p.key, <>{p.label} — <CreditAmount amount={p.credits} /></>])
);
const PLAN_PRICES = Object.fromEntries(
  Object.values(CREDIT_PLANS).map((p) => [p.key, p.price])
);
const POLAR_ENABLED_PLANS = new Set(
  Object.values(CREDIT_PLANS).filter((p) => p.polarEnabled).map((p) => p.key)
);
const POLAR_CARD_PAYMENTS_AVAILABLE = process.env.NEXT_PUBLIC_POLAR_CARD_PAYMENTS_AVAILABLE === "true";
const BANK_QR_SRC = "/gotyme-transfer-qr.png";
const RECEIPT_EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

function BankTransferLogos({ className }) {
  return (
    <span className={className}>
      <img className={styles.goTymeLogo} src="/logos/gotyme-bank.png" alt="GoTyme Bank" />
      <img src="/logos/gcash.svg" alt="GCash" />
      <img src="/logos/maya.png?v=2" alt="Maya" />
    </span>
  );
}

const TopUpModal = memo(function TopUpModal({ show = true, user, supabase: supabaseProp, initialPlanKey = "pro", initialStep = 1, onClose, onLoginRequired, onCreditUpdated, previewOnly = false }) {
  const [fallbackSupabase] = useState(() => previewOnly ? null : createClient());
  const supabase = supabaseProp || fallbackSupabase;
  const [step, setStep] = useState(initialStep);
  const [form, setForm] = useState({ plan: CREDIT_PLANS[initialPlanKey] ? initialPlanKey : "pro", screenshotFile: null });
  const [submitted, setSubmitted] = useState(false);
  const [receiptGuideVisible, setReceiptGuideVisible] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isStartingPolar, setIsStartingPolar] = useState(false);
  const [activeTab, setActiveTab] = useState("plans");
  const [logs, setLogs] = useState([]);
  const [isLoadingLogs, setIsLoadingLogs] = useState(false);
  const topUpViewTracked = useRef(false);
  const [isStartingQr, setIsStartingQr] = useState(false);
  const [qrPhData, setQrPhData] = useState(null);
  const [qrPaymentStatus, setQrPaymentStatus] = useState("pending");
  const checkoutRequest = useRef(null);
  const receiptInput = useRef(null);
  const qrExpiry = useQrExpiry(qrPhData?.expiresAt, show && step === 'qr_display');
  const qrUnavailable = qrExpiry.expired || ["expired", "failed"].includes(qrPaymentStatus);
  const resetQrCheckout = useCallback(() => {
    checkoutRequest.current?.abort();
    setIsStartingQr(false);
    setQrPhData(null);
    setQrPaymentStatus("pending");
  }, []);

  useEffect(() => {
    if (!show) {
      resetQrCheckout();
    }
    return () => checkoutRequest.current?.abort();
  }, [show, resetQrCheckout]);

  useEffect(() => {
    if (show && CREDIT_PLANS[initialPlanKey]) {
      setForm((current) => current.plan === initialPlanKey ? current : { ...current, plan: initialPlanKey });
      setStep(initialStep);
      setActiveTab("plans");
    }
  }, [show, initialPlanKey, initialStep]);

  useEffect(() => {
    if (previewOnly) return;
    if (show && !topUpViewTracked.current) {
      trackEvent("top_up_view", { default_plan: form.plan });
      topUpViewTracked.current = true;
    } else if (!show) {
      topUpViewTracked.current = false;
    }
  }, [show, form.plan, previewOnly]);

  useEffect(() => {
    if (activeTab === "history" && user) {
      setIsLoadingLogs(true);

      const fetchLogs = async () => {
        try {
          const { data: { session } } = await supabase.auth.getSession();
          const token = session?.access_token;
          if (!token) throw new Error("No session");

          const response = await fetch("/api/credit-logs", {
            headers: {
              Authorization: `Bearer ${token}`
            }
          });
          const data = await response.json();
          if (response.ok && data.logs) {
            setLogs(data.logs);
          } else {
            console.error("Failed to fetch logs:", data.error);
          }
        } catch (err) {
          console.error("Error fetching logs:", err);
        } finally {
          setIsLoadingLogs(false);
        }
      };

      fetchLogs();
    }
  }, [activeTab, user, supabase]);

  const handleClose = useCallback(() => {
    resetQrCheckout();
    onClose();
    setStep(1);
    setSubmitted(false);
    setIsStartingPolar(false);
    setActiveTab("plans");
    setForm({ plan: CREDIT_PLANS[initialPlanKey] ? initialPlanKey : "pro", screenshotFile: null });
  }, [initialPlanKey, onClose, resetQrCheckout]);

  useEffect(() => {
    if (!show || step !== 'qr_display' || !qrPhData?.localPaymentId) return;
    const controller = new AbortController();
    let timer;
    const plan = CREDIT_PLANS[qrPhData.planKey];
    const deadline = qrExpiryTimestamp(qrPhData.expiresAt);

    const poll = async () => {
      let delay = 3000;
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session?.access_token || controller.signal.aborted) return;
        const res = await fetch(`/api/payments/paymongo/status?localPaymentId=${encodeURIComponent(qrPhData.localPaymentId)}`, {
          signal: controller.signal,
          headers: { Authorization: 'Bearer ' + session.access_token },
          cache: "no-store",
        });
        delay = Math.max(delay, (Number(res.headers.get('Retry-After')) || 0) * 1000);
        const statusData = res.ok ? await res.json() : null;
        if (controller.signal.aborted) return;
        if (statusData?.status === 'paid') {
          checkoutRequest.current?.abort();
          setIsStartingQr(false);
          setStep('success');
          toast.success("Payment completed! Your credits have been added.");
          trackEvent("purchase", {
            transaction_id: qrPhData.localPaymentId,
            currency: "PHP",
            value: plan.amount / 100,
            payment_provider: "paymongo",
            plan: plan.key,
            items: [{ item_id: plan.key, item_name: plan.label, quantity: 1 }],
          });
          window.dispatchEvent(new CustomEvent("syncraft:credits-updated"));
          onCreditUpdated?.();
          return;
        }
        if (["failed", "expired"].includes(statusData?.status)) {
          setQrPaymentStatus(statusData.status);
          if (statusData.status === 'failed') return;
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        console.error("[PayMongo] Payment confirmation check failed:", error);
      }
      // Hide the QR at expiry, but briefly allow a payment made just before
      // expiry to finish confirming. Never mark a payment failed by the timer.
      if (!controller.signal.aborted && deadline != null && Date.now() < deadline + 60_000) {
        timer = setTimeout(poll, delay);
      }
    };
    poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [show, step, qrPhData, onCreditUpdated, supabase]);

  const handleStartPaymongoCheckout = useCallback(async () => {
    if (!user) {
      onLoginRequired?.();
      return;
    }
    if (checkoutRequest.current && !checkoutRequest.current.signal.aborted) return;
    const controller = new AbortController();
    checkoutRequest.current = controller;
    setIsStartingQr(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (controller.signal.aborted) return;
      if (!token) throw new Error("Please log in again before checkout.");

      const response = await fetch("/api/payments/paymongo/checkout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ planKey: form.plan }),
        signal: controller.signal,
      });

      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(data.error || "Failed to start PayMongo checkout");
      if (!data.qrBase64) throw new Error("PayMongo did not return a QR code");

      setQrPaymentStatus("pending");
      setQrPhData({ ...data, planKey: form.plan });
      setStep('qr_display');
      const selectedPlan = CREDIT_PLANS[form.plan];
      trackEvent("begin_checkout", {
        currency: "PHP",
        value: selectedPlan.amount / 100,
        payment_provider: "paymongo",
        plan: selectedPlan.key,
      });


    } catch (err) {
      if (!controller.signal.aborted) toast.error(err.message || "Failed to start PayMongo checkout");
    } finally {
      if (checkoutRequest.current === controller) {
        checkoutRequest.current = null;
        setIsStartingQr(false);
      }
    }
  }, [user, form.plan, supabase, onLoginRequired]);

  const handleStartBankTransfer = useCallback(async () => {
    if (previewOnly) {
      setStep('bank_qr');
      return;
    }
    if (!user) {
      onLoginRequired?.();
      return;
    }
    if (checkoutRequest.current && !checkoutRequest.current.signal.aborted) return;

    const controller = new AbortController();
    checkoutRequest.current = controller;
    setIsStartingQr(true);
    try {
      const { data, error } = await supabase.from('payment_requests')
        .select('id')
        .eq('user_id', user.id)
        .eq('status', 'pending')
        .limit(1)
        .abortSignal(controller.signal)
        .maybeSingle();
      if (controller.signal.aborted) return;
      if (error) throw error;
      if (data) {
        toast.error('You already have a payment pending review. Please wait for verification before paying again.');
        return;
      }
      setStep('bank_qr');
      trackEvent('begin_checkout', {
        currency: 'PHP',
        value: CREDIT_PLANS[form.plan].amount / 100,
        payment_provider: 'gotyme_bank_transfer',
        plan: form.plan,
      });
    } catch {
      if (!controller.signal.aborted) toast.error('Unable to check your payment status. Please try again.');
    } finally {
      if (checkoutRequest.current === controller) {
        checkoutRequest.current = null;
        setIsStartingQr(false);
      }
    }
  }, [form.plan, onLoginRequired, previewOnly, supabase, user]);

  const handleStartPolarCheckout = useCallback(async () => {
    if (!user) {
      onLoginRequired?.();
      return;
    }
    if (!POLAR_CARD_PAYMENTS_AVAILABLE) {
      toast.error("Card payments are being prepared. Please use QR Ph for now.");
      return;
    }
    if (!POLAR_ENABLED_PLANS.has(form.plan)) {
      toast.error("Please choose Basic through Elite for card payments.");
      return;
    }

    setIsStartingPolar(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) throw new Error("Please log in again before checkout.");

      const response = await fetch("/api/payments/polar/checkout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ plan: form.plan }),
      });

      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Failed to start card checkout");
      if (!data.checkoutUrl) throw new Error("Card checkout URL is missing");

      const selectedPlan = CREDIT_PLANS[form.plan];
      trackEvent("begin_checkout", {
        currency: selectedPlan.polarCurrency,
        value: selectedPlan.polarAmount / 100,
        payment_provider: "polar",
        plan: selectedPlan.key,
      });
      window.location.href = data.checkoutUrl;
    } catch (err) {
      toast.error(err.message || "Failed to start card checkout");
    } finally {
      setIsStartingPolar(false);
    }
  }, [form.plan, onLoginRequired, supabase, user]);

  const handleSubmit = useCallback(async () => {
    if (previewOnly) return;
    if (!form.screenshotFile) {
      toast.error("Please upload proof of payment.");
      return;
    }
    const fileExt = RECEIPT_EXTENSIONS[form.screenshotFile.type];
    if (!fileExt) {
      toast.error("Please choose a PNG, JPEG, or WebP receipt image.");
      return;
    }
    if (!user?.email) {
      toast.error("Please sign in with your Syncraft account email.");
      return;
    }

    setIsSubmitting(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) throw new Error("Please log in again before submitting payment proof.");

      const fileName = `proof_${user.id}_${Date.now()}.${fileExt}`;

      const { error: uploadError } = await supabase.storage
        .from("payment_proofs")
        .upload(fileName, form.screenshotFile);
      if (uploadError) throw uploadError;

      const { data: publicData } = supabase.storage.from("payment_proofs").getPublicUrl(fileName);

      const response = await fetch("/api/payments/gcash/submit", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          plan: form.plan,
          proofUrl: publicData.publicUrl,
        }),
      });

      const data = await response.json();

      if (!response.ok) throw new Error(data.error || "Failed to submit payment request.");

      setSubmitted(true);
      trackEvent("generate_lead", {
        lead_source: "gotyme_qr_payment_request",
        plan: form.plan,
      });
    } catch (err) {
      toast.error(`Error submitting request: ${err.message}`);
    } finally {
      setIsSubmitting(false);
    }
  }, [form, user, supabase, previewOnly]);

  const showBankTransfer = show && TEMPORARY_BANK_QR_ENABLED && activeTab === 'plans' && !submitted && step === 'bank_qr';
  useEffect(() => {
    if (!showBankTransfer) {
      setReceiptGuideVisible(false);
      return;
    }
    const timer = setTimeout(() => setReceiptGuideVisible(true), 1000);
    return () => clearTimeout(timer);
  }, [showBankTransfer]);

  if (!show) return null;
  const receiptFile = form.screenshotFile;
  const hasReceipt = Boolean(receiptFile && Object.hasOwn(RECEIPT_EXTENSIONS, receiptFile.type));
  const cannotSubmit = previewOnly || !user?.email || !hasReceipt || isSubmitting;

  return (
    <div className="modal-overlay" onClick={handleClose} style={{ padding: '24px' }}>
      <div className="modal-content credits-modal" style={{ maxWidth: (activeTab === 'plans' && step === 1) ? '1080px' : '720px', width: '100%', maxHeight: 'min(840px, calc(100dvh - 64px))', padding: '0', overflow: 'hidden', borderRadius: '16px', border: '1px solid #333', background: '#111', display: 'flex', flexDirection: 'column', transition: 'max-width 0.3s ease', margin: '0 auto' }} onClick={(e) => e.stopPropagation()}>

        <header className={styles.header}>
          <div className={styles.heading}>
            <span className={styles.headingIcon}><Wallet size={17} aria-hidden="true" /></span>
            <div><h2>Credits & top-ups</h2><p>{previewOnly ? 'Local preview. Do not send a payment.' : 'Your balance, your next project.'}</p></div>
          </div>
          <button type="button" className={styles.close} aria-label="Close credits dialog" onClick={handleClose}><X size={16} /></button>
        </header>
        <nav className={styles.navigation} aria-label="Credits sections">
          <div className={styles.tabs}>
            <button type="button" aria-pressed={activeTab === 'plans'} className={activeTab === 'plans' ? styles.activeTab : ''} onClick={() => { resetQrCheckout(); setActiveTab('plans'); setStep(1); }}>
              <Package size={14} aria-hidden="true" /> Credit packages
            </button>
            <button type="button" aria-pressed={activeTab === 'history'} className={activeTab === 'history' ? styles.activeTab : ''} onClick={() => { resetQrCheckout(); setActiveTab('history'); setStep(1); }}>
              <History size={14} aria-hidden="true" /> Credit history
            </button>
          </div>
        </nav>
        <div style={{ background: '#111', padding: '20px', overflowY: 'auto', minHeight: 0 }}>
          {activeTab === 'history' ? (
            <CreditHistory logs={logs} loading={isLoadingLogs} signedIn={Boolean(user)} />
          ) : submitted ? (
            <div style={{ textAlign: 'center', padding: '20px 0' }}>
              <div style={{ marginBottom: '12px', display: 'flex', justifyContent: 'center' }}>
                <CheckCircle size={48} color="#4ade80" strokeWidth={1.5} />
              </div>
              <h3 style={{ margin: '0 0 8px', color: '#4ade80', fontWeight: '700' }}>Request Submitted!</h3>
              <p style={{ color: '#888', fontSize: '13px', margin: '0 0 8px' }}>We received your payment request.</p>
              <div style={{ background: '#111', border: '1px solid #18181b', borderRadius: '8px', padding: '14px', margin: '16px 0', textAlign: 'left' }}>
                <p style={{ margin: '0 0 8px', color: '#aaa', fontSize: '12px', display: 'flex', alignItems: 'center' }}><Package size={14} style={{ marginRight: '6px', color: '#888' }} /> Package: <strong style={{ color: '#d4ff59', marginLeft: '6px' }}>{PLAN_LABELS[form.plan]}</strong></p>
                <p style={{ margin: 0, color: '#aaa', fontSize: '12px', display: 'flex', alignItems: 'center' }}><Mail size={14} style={{ marginRight: '6px', color: '#888' }} /> Account: <strong style={{ color: '#fff', marginLeft: '6px' }}>{user?.email}</strong></p>
              </div>
              <p style={{ color: '#aaa', fontSize: '12px', margin: '0 0 20px' }}>
                Please wait <strong>1–5 minutes</strong> for payment verification. Your credits will be added once approved.
              </p>
              <button onClick={handleClose} style={{ width: '100%', padding: '12px', background: '#222', color: '#fff', border: '1px solid #444', borderRadius: '8px', cursor: 'pointer', fontWeight: '600', fontSize: '13px' }}>Close</button>
            </div>
          ) : step === 1 ? (
            <PricingSection
              compact
              isSignedIn={Boolean(user) || previewOnly}
              onSelectPlan={(planKey) => {
                if (!user && !previewOnly) {
                  onLoginRequired?.();
                  return;
                }
                setForm((current) => ({ ...current, plan: planKey }));
                setStep(2);
              }}
            />
          ) : step === 2 ? (
            <section className={styles.paymentStep} aria-labelledby="payment-method-heading">
              <div className={styles.paymentIntro}>
                <span className={styles.paymentEyebrow}>Payment Method</span>
                <h2 id="payment-method-heading">Choose how to pay</h2>
                <p className={styles.paymentSelection}>
                  Selected: <strong>{PLAN_LABELS[form.plan]}</strong> · <strong>{PLAN_PRICES[form.plan]}</strong>
                </p>
                {form.plan === 'tingi' && (
                  <p className={styles.paymentPlanNote}>
                    {TEMPORARY_BANK_QR_ENABLED
                      ? `${CREDIT_PLANS.tingi.label} is available through GoTyme QR transfer.`
                      : `${CREDIT_PLANS.tingi.label} is available through QR Ph using GCash, Maya, or a supported banking app.`}
                  </p>
                )}
              </div>

              <div className={styles.paymentMethods}>
                <button
                  type="button"
                  className={styles.paymentMethod}
                  onClick={handleStartPaymongoCheckout}
                  disabled={TEMPORARY_BANK_QR_ENABLED || previewOnly || isStartingQr || isStartingPolar}
                >
                  <span className={styles.headingIcon}><QrCode size={20} aria-hidden="true" /></span>
                  <span className={styles.paymentCopy}>
                    <span className={styles.paymentTitle}>
                      <strong>QR Ph (GCash & Maya)</strong>
                      {TEMPORARY_BANK_QR_ENABLED
                        ? <span className={styles.paymentStatus}>Unavailable</span>
                        : <span className={styles.paymentStatusActive}>{isStartingQr ? 'Loading…' : 'Instant credit'}</span>}
                    </span>
                    <span className={styles.paymentDescription}>
                      {TEMPORARY_BANK_QR_ENABLED
                        ? 'You can still pay by bank transfer.'
                        : `Scan dynamic QR with GCash, Maya, ShopeePay, or PH banking apps (${PLAN_PRICES[form.plan]}).`}
                    </span>
                    <span className={styles.paymentBrands}>
                      <img src="/logos/qrph.png?v=2" alt="QR Ph" />
                      <img src="/logos/gcash.svg" alt="GCash" />
                      <img src="/logos/maya.png?v=2" alt="Maya" />
                    </span>
                  </span>
                  {!TEMPORARY_BANK_QR_ENABLED && <ArrowRight size={18} className={styles.paymentArrow} aria-hidden="true" />}
                </button>

                {TEMPORARY_BANK_QR_ENABLED && <button
                  type="button"
                  className={styles.paymentMethod}
                  onClick={handleStartBankTransfer}
                  disabled={isStartingQr || isStartingPolar}
                >
                  <span className={styles.headingIcon}><QrCode size={20} aria-hidden="true" /></span>
                  <span className={styles.paymentCopy}>
                    <span className={styles.paymentTitle}>
                      <strong>GoTyme Bank Transfer</strong>
                      <span className={styles.paymentStatusTemporary}>Temporary</span>
                    </span>
                    <span className={styles.paymentDescription}>{isStartingQr ? 'Checking payment status…' : `Pay ${PLAN_PRICES[form.plan]} with GoTyme, GCash, or Maya and upload your receipt.`}</span>
                    <BankTransferLogos className={styles.paymentBrands} />
                  </span>
                  <ArrowRight size={18} className={styles.paymentArrow} aria-hidden="true" />
                </button>}

                <button
                  type="button"
                  className={styles.paymentMethod}
                  onClick={handleStartPolarCheckout}
                  disabled={previewOnly || !POLAR_CARD_PAYMENTS_AVAILABLE || isStartingPolar || isStartingQr || form.plan === 'tingi'}
                  aria-label={form.plan === 'tingi' ? `Card payments are unavailable for ${CREDIT_PLANS.tingi.label}` : POLAR_CARD_PAYMENTS_AVAILABLE ? 'Pay by Visa or Mastercard' : 'Card payments are being prepared'}
                  aria-describedby="card-payment-status"
                >
                  <span className={styles.headingIcon}><CreditCard size={20} aria-hidden="true" /></span>
                  <span className={styles.paymentCopy}>
                    <span className={styles.paymentTitle}>
                      <strong>Card / International</strong>
                      <span className={styles.paymentStatus}>{form.plan === 'tingi' ? `Unavailable for ${CREDIT_PLANS.tingi.label}` : isStartingPolar ? 'Opening checkout…' : POLAR_CARD_PAYMENTS_AVAILABLE ? 'Secure checkout' : 'Setup in progress'}</span>
                    </span>
                    <span id="card-payment-status" className={styles.paymentDescription}>
                      {form.plan === 'tingi'
                        ? 'Choose a different plan to pay by card.'
                        : POLAR_CARD_PAYMENTS_AVAILABLE
                        ? `Pay securely with Visa or Mastercard (${CREDIT_PLANS[form.plan]?.polarPrice || ''}).`
                        : 'Card payments are being prepared.'}
                    </span>
                    <span className={styles.paymentBrands} aria-hidden="true">
                      <img src="/logos/visa.svg" alt="" />
                      <img src="/logos/mastercard.svg" alt="" />
                    </span>
                  </span>
                </button>

              </div>

              <div role="status" className={styles.paymentNotice}>
                <CheckCircle size={16} aria-hidden="true" />
                <span>{TEMPORARY_BANK_QR_ENABLED
                  ? 'GoTyme QR credits are added after we verify your transfer.'
                  : 'Available payment methods add credits automatically after successful payment.'}</span>
              </div>

              <div className={styles.paymentFooter}>
                <button type="button" className={`${styles.close} ${styles.paymentBack}`} onClick={() => setStep(1)} disabled={isStartingPolar || isStartingQr}>← Back to Plans</button>
              </div>
            </section>
          ) : step === 'success' ? (
            <div style={{ padding: '40px 24px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
              <div style={{ width: '72px', height: '72px', borderRadius: '50%', background: 'rgba(74, 222, 128, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: '20px', border: '1px solid #4ade80' }}>
                <CheckCircle size={40} color="#4ade80" />
              </div>
              <h2 style={{ fontSize: '26px', fontWeight: '800', color: '#fff', margin: '0 0 8px' }}>Payment Completed! 🎉</h2>
              <p style={{ color: '#aaa', fontSize: '15px', margin: '0 0 28px', maxWidth: '420px', lineHeight: '1.5' }}>
                <strong style={{ color: '#d4ff59' }}><CreditAmount amount={CREDIT_PLANS[form.plan]?.credits || 24} /></strong> have been added directly to your account.
              </p>
              <button
                onClick={handleClose}
                style={{ padding: '14px 36px', background: '#d4ff59', color: '#000', border: 'none', borderRadius: '10px', fontWeight: '700', fontSize: '15px', cursor: 'pointer', transition: 'all 0.2s', boxShadow: '0 4px 16px rgba(212, 255, 89, 0.25)' }}
                onMouseOver={(e) => e.currentTarget.style.opacity = '0.9'}
                onMouseOut={(e) => e.currentTarget.style.opacity = '1'}
              >
                Start Creating Now →
              </button>
            </div>
          ) : step === 'qr_display' && qrPhData ? (
            <section className={styles.paymentStep} aria-labelledby="qr-payment-heading">
              <div className={styles.paymentIntro}>
                <div className={styles.qrIntroRow}>
                  <span className={styles.paymentEyebrow}>Scan to pay with QR Ph</span>
                  <div className={`${styles.qrCountdown} ${qrUnavailable || qrExpiry.remainingSeconds <= 120 ? styles.qrCountdownWarning : ''}`}>
                    <Clock3 size={14} aria-hidden="true" />
                    <span>{qrUnavailable ? 'QR inactive' : 'Expires in'}</span>
                    <strong role="timer" aria-label="Time remaining to pay" aria-live="off">{qrUnavailable ? '00:00' : qrExpiry.label}</strong>
                  </div>
                </div>
                <h2 id="qr-payment-heading">{PLAN_LABELS[form.plan]} · {PLAN_PRICES[form.plan]}</h2>
                <p className={styles.qrSubtitle}>Scan with GCash, Maya, ShopeePay, or any banking app</p>
              </div>

              <div className={styles.qrLayout}>
                <div className={styles.qrCodeCard}>
                  {qrUnavailable ? (
                    <div className={styles.qrExpiredPlaceholder}>
                      <Clock3 size={36} aria-hidden="true" />
                      <strong>{qrPaymentStatus === 'failed' ? 'QR unavailable' : 'QR expired'}</strong>
                      <p>Do not scan or pay using this code or a saved screenshot.</p>
                    </div>
                  ) : (
                    <img className={styles.qrCode} src={qrPhData.qrBase64} alt="QR Ph Payment Code" />
                  )}
                  <div className={`${styles.paymentBrands} ${styles.qrBrands}`}>
                    <img src="/logos/qrph.png?v=2" alt="QR Ph" />
                    <img src="/logos/gcash.svg" alt="GCash" />
                    <img src="/logos/maya.png?v=2" alt="Maya" />
                  </div>
                </div>

                <div className={styles.qrDetails}>
                  <div className={styles.qrStatusRow}>
                    <span className={styles.qrProvider}>PAYMONGO QRPH</span>
                    <span role="status" className={styles.paymentStatus}>{qrUnavailable ? (qrPaymentStatus === 'failed' ? 'Payment failed' : 'QR expired') : 'Waiting for payment'}</span>
                  </div>
                  <div className={styles.qrAmount}>
                    <span>Amount Due</span>
                    <div>
                      <strong>{PLAN_PRICES[form.plan]}</strong>
                      <span>(<CreditAmount amount={CREDIT_PLANS[form.plan]?.credits || 0} />)</span>
                    </div>
                  </div>

                  {qrUnavailable ? (
                    <p className={styles.qrExpiryNotice}>Generate a new QR only if you have not paid. If money was already deducted, do not pay again. Wait for confirmation or contact support with your receipt.</p>
                  ) : <ol className={styles.qrInstructions}>
                    <li><span>Open <strong>GCash</strong>, <strong>Maya</strong>, or any banking app and tap <strong>Scan QR</strong>.</span></li>
                    <li><span>Pay before the countdown ends. Do not reuse a saved QR after it expires.</span></li>
                    <li><span>Credits will be <strong>added automatically</strong> to your account.</span></li>
                  </ol>}

                  <div className={styles.qrFooter}>
                    {qrUnavailable && (
                      <button type="button" className={styles.qrRegenerate} onClick={handleStartPaymongoCheckout} disabled={isStartingQr}>
                        {isStartingQr ? 'Generating new QR…' : 'Generate new QR'}
                      </button>
                    )}
                    <button
                      type="button"
                      className={`${styles.close} ${styles.paymentBack} ${styles.qrBack}`}
                      onClick={() => {
                        resetQrCheckout();
                        setStep(2);
                      }}
                    >
                      ← Back to Payment Methods
                    </button>
                  </div>
                </div>
              </div>
            </section>
          ) : showBankTransfer ? (
            <section className={styles.paymentStep} aria-labelledby="bank-payment-heading">
              <div className={styles.paymentIntro}>
                <div className={styles.qrIntroRow}>
                  <span className={styles.paymentEyebrow}>Scan to pay</span>
                  <span className={styles.paymentStatusTemporary}>Temporary</span>
                </div>
                <h2 id="bank-payment-heading">GoTyme Bank Transfer</h2>
                <p className={styles.qrSubtitle}>{PLAN_LABELS[form.plan]}</p>
              </div>

              {receiptGuideVisible && (
                <div className={styles.receiptGuideCard}>
                  <details open className={styles.receiptGuide} onToggle={event => {
                    const guide = event.currentTarget;
                    const video = guide.querySelector('video');
                    if (!guide.open) video?.pause();
                    else video?.play().catch(() => {
                      // Native controls remain available if the browser blocks playback.
                    });
                  }}>
                    <summary>
                      <CirclePlay size={20} aria-hidden="true" />
                      <span>Watch how to upload and submit your receipt</span>
                      <ChevronDown size={16} aria-hidden="true" />
                    </summary>
                    <video
                      controls
                      autoPlay
                      muted
                      loop
                      playsInline
                      src="/videos/gotyme-receipt-guide.mp4"
                      poster="/videos/gotyme-receipt-guide.webp"
                      aria-label="How to upload and submit your GoTyme receipt"
                      width={1200}
                      height={928}
                    />
                  </details>
                  <p className={styles.receiptReminder}>
                    To receive your credits, please <strong>upload your receipt</strong> and tap <strong>Submit Payment</strong>.
                  </p>
                </div>
              )}

              <div className={styles.qrLayout}>
                <div className={styles.qrCodeCard}>
                  <img className={styles.qrCode} src={BANK_QR_SRC} width={856} height={856} alt="GoTyme Bank InstaPay transfer QR code" />
                  <BankTransferLogos className={`${styles.paymentBrands} ${styles.qrBrands}`} />
                  <a className={styles.downloadQr} href={BANK_QR_SRC} download>
                    <Download size={14} aria-hidden="true" /> Save QR
                  </a>
                </div>

                <div className={styles.qrDetails}>
                  <div className={styles.qrStatusRow}>
                    <span className={styles.qrProvider}>GOTYME BANK · INSTAPAY</span>
                    <span className={styles.paymentStatus}>Manual verification</span>
                  </div>
                  <div className={styles.qrAmount}>
                    <span>Amount due</span>
                    <div><strong>{PLAN_PRICES[form.plan]}</strong></div>
                  </div>
                  <ol className={styles.qrInstructions}>
                    <li><span>Scan the code in GoTyme, GCash, or Maya. In GCash, use <strong>Transfer → Local → Scan/Upload Bank QR</strong>.</span></li>
                    <li><span>Check that the recipient is <strong>Jay Luis Cano</strong> with account ending in <strong>5006</strong>, then enter the exact amount.</span></li>
                    <li><span>After paying, tap <strong>Upload receipt</strong> and choose your screenshot. Then tap <strong>Submit Payment</strong> to send it for verification.</span></li>
                  </ol>

                  <div className={styles.qrFooter}>
                    <button type="button" className={`${styles.close} ${styles.paymentBack} ${styles.qrBack}`} disabled={isSubmitting} onClick={() => setStep(2)}>
                      Back to Payment Methods
                    </button>
                  </div>
                </div>
              </div>
            </section>
          ) : null}
        </div>
        {showBankTransfer && (
          <footer className={styles.receiptFooter}>
            <div className={styles.receiptStatus}>
              <strong>Proof of payment</strong>
              <p className={receiptFile && !hasReceipt ? styles.receiptError : undefined} aria-live="polite">
                {hasReceipt ? (
                  <><CheckCircle size={14} aria-hidden="true" /><span title={receiptFile.name}>{receiptFile.name}</span></>
                ) : receiptFile ? 'Choose a PNG, JPG, or WebP image.' : 'After paying, attach a PNG, JPG, or WebP receipt.'}
              </p>
              {hasReceipt && <p className={styles.receiptNext}>Tap Submit Payment to send it for review.</p>}
            </div>
            <div className={styles.receiptActions}>
              <input
                ref={receiptInput}
                type="file"
                accept={Object.keys(RECEIPT_EXTENSIONS).join(',')}
                hidden
                disabled={isSubmitting}
                onChange={event => {
                  const file = event.target.files?.[0];
                  if (file) setForm(current => ({ ...current, screenshotFile: file }));
                  event.target.value = '';
                }}
              />
              <button
                type="button"
                className={hasReceipt ? styles.receiptSecondary : styles.receiptPrimary}
                disabled={isSubmitting}
                onClick={() => receiptInput.current?.click()}
              >
                <Upload size={16} aria-hidden="true" /> {hasReceipt ? 'Change receipt' : 'Upload receipt'}
              </button>
              {hasReceipt && (
                <button type="button" className={styles.receiptPrimary} disabled={cannotSubmit} onClick={handleSubmit}>
                  {isSubmitting ? 'Submitting…' : 'Submit Payment'}
                </button>
              )}
            </div>
          </footer>
        )}
      </div>
    </div>
  );
});

export default TopUpModal;

"use client";

import CreditAmount from '@/components/CreditAmount';
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, CreditCard, Layers } from "lucide-react";
import { CREDIT_PLANS } from "@/lib/paymentPlans";
import { TEMPORARY_BANK_QR_ENABLED } from "@/lib/paymentMethods.mjs";
import { CREDIT_COST } from "@/lib/pricing";
import CurrencyToggle from "@/components/CurrencyToggle";
import SectionBadge from "./SectionBadge";
import styles from "./PricingSection.module.css";

const PLAN_DETAILS = {
  tingi: "Small package for quick tests.",
  basic: "Great for hobbyists printing occasionally.",
  starter: "Ideal for small businesses taking their first steps.",
  pro: "Perfect for print shops & growing design studios.",
  elite: "For high-volume agencies & power users.",
};

const PLANS = Object.values(CREDIT_PLANS).map((plan) => ({
  ...plan,
  description: PLAN_DETAILS[plan.key],
  generations: Math.floor(plan.credits / CREDIT_COST.trace),
  popular: plan.key === "pro",
  elitePromo: plan.key === "elite",
}));

export default function PricingSection({ isSignedIn, onSelectPlan, compact = false }) {
  const [currency, setCurrency] = useState("PHP");
  const section = useRef(null);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    if (compact) return;
    const observer = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting));
    observer.observe(section.current);
    return () => observer.disconnect();
  }, [compact]);

  return (
    <section ref={section} data-pricing-visible={inView} id={compact ? undefined : "pricing"} className={`${styles.section}${compact ? ` ${styles.compact}` : ""}`} aria-labelledby={compact ? undefined : "pricing-heading"} aria-label={compact ? "Credit packages" : undefined}>
      {!compact && <header className={styles.header}>
        <SectionBadge className={styles.eyebrow}>Pricing plan</SectionBadge>
        <h2 id={compact ? "modal-pricing-heading" : "pricing-heading"}>More room to <span>create.</span></h2>
        <p className={styles.intro}>Choose your credits. Use them across your creative tools.</p>
      </header>}

      <CurrencyToggle value={currency} onChange={setCurrency} />

      <div className={styles.grid}>
        {PLANS.map((plan) => (
          <article className={`${styles.card}${plan.popular ? ` ${styles.popular}` : ""}${plan.elitePromo ? ` ${styles.elite}` : ""}`} key={plan.key}>
            <div className={styles.planBanner}>{plan.popular ? "Recommended" : plan.elitePromo ? "Best value" : "Credit package"}</div>
            <div className={styles.cardBody}>
            <div className={styles.cardTopline}>
              <h3>{plan.label}</h3>
            </div>

            <div className={styles.priceBlock}>
              <p className={styles.price}>
                {currency === "USD" && plan.polarPrice ? plan.polarPrice : plan.gcashPrice || plan.price}
              </p>
              <span className={styles.purchaseType}>one-time purchase</span>
            </div>
            <p className={styles.credits}><CreditAmount amount={plan.credits.toLocaleString()} /></p>
            <p className={styles.description}>{plan.description}</p>
            <ul className={styles.features}>
              <li><Check size={13} aria-hidden="true" /><span>Up to <strong>{Math.floor(plan.credits / CREDIT_COST.logoGenerate)} logos</strong> in Logo Studio</span></li>
              <li><Check size={13} aria-hidden="true" /><span>Or <strong>{Math.floor(plan.credits / CREDIT_COST.logoVariations)} logo variations</strong></span></li>
              <li><Check size={13} aria-hidden="true" /><span>Or <strong>{plan.generations} standard extractions</strong></span></li>
              <li><Check size={13} aria-hidden="true" /><span>Use credits across creative tools</span></li>
              <li><Check size={13} aria-hidden="true" /><span>Export files in supported workflows</span></li>
              {plan.key === "tingi" && <li><Check size={13} aria-hidden="true" /><span>PHP only · {TEMPORARY_BANK_QR_ENABLED ? "GoTyme QR transfer" : "QR Ph payment"}</span></li>}
              {plan.elitePromo && <li className={styles.bonus}><Check size={13} aria-hidden="true" /><span>DesaynScale lifetime image upscaling included</span></li>}
            </ul>
            <button type="button" className={styles.cta} onClick={() => onSelectPlan(plan.key)}>
              {isSignedIn ? "Select Plan" : "Log in to Purchase"}
              <ArrowRight size={14} aria-hidden="true" />
            </button>

            </div>
          </article>
        ))}
      </div>

      <div className={styles.notes}>
        <div className={styles.creditGuide}>
          <h3><Layers size={16} aria-hidden="true" />Credits per output</h3>
          <dl className={styles.rates}>
            <div><dt>New logo</dt><dd><CreditAmount amount={CREDIT_COST.logoGenerate} unit="" /></dd></div>
            <div><dt>Logo variation</dt><dd><CreditAmount amount={CREDIT_COST.logoVariations} unit="" /></dd></div>
            <div><dt>1K extraction</dt><dd><CreditAmount amount={CREDIT_COST.trace} unit="" /></dd></div>
          </dl>
          <p>Each estimate uses your full balance for one tool. You can mix tools. Higher resolutions cost more.</p>
        </div>
        <div className={styles.cardGuide}>
          <h3><CreditCard size={16} aria-hidden="true" />International cards</h3>
          <p>To keep fees low, <strong>{CREDIT_PLANS.tingi.label} ({CREDIT_PLANS.tingi.price})</strong> only accepts local QR payments in PHP.</p>
          <p>USD prices are set separately and may include processing, cross-border and currency conversion fees, plus taxes.</p>
        </div>
      </div>
    </section>
  );
}

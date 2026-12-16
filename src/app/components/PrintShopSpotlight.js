"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { communityFetch } from "@/utils/communityClient";
import { pilotEnabled } from "@/lib/objectLayers/review.mjs";
import ShopApplication from "./ShopApplication";
import ShopBanner from "./ShopBanner";
import VectorizerBanner from "./VectorizerBanner";
import SeparateArtBanner from "./SeparateArtBanner";
import styles from "./PrintShopSpotlight.module.css";

const sample = "/samples/featured-garments/tidal";
const slideNames = ["Print shop", "VELA Vectorizer Pro"];
if (pilotEnabled) slideNames.push("Separate Art");

function SpotlightCarousel({ children, onVectorize, dialogOpen }) {
  const viewport = useRef(null);
  const touch = useRef(null);
  const [step, setStep] = useState(0);
  const [visible, setVisible] = useState(false);
  const [focused, setFocused] = useState(false);
  const count = slideNames.length;
  const current = step % count;
  // Keep the current artwork mounted as it fades out. Alternate projects on each return.
  function advance() { setStep(n => (n + 1) % (count * 2)); }

  useEffect(() => {
    let inView = false;
    const syncVisibility = () => setVisible(inView && !document.hidden);
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.intersectionRatio >= 0.35;
      syncVisibility();
    }, { threshold: 0.35 });
    observer.observe(viewport.current);
    document.addEventListener("visibilitychange", syncVisibility);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", syncVisibility);
    };
  }, []);

  useEffect(() => {
    if (!visible || focused || dialogOpen) return;
    const timer = setTimeout(advance, 6500);
    return () => clearTimeout(timer);
  }, [step, visible, focused, dialogOpen]);

  return <>
    <div ref={viewport} className={styles.viewport}
      onFocus={e => setFocused(e.target.matches(":focus-visible"))} onBlur={() => setFocused(false)}
      onTouchStart={e => { touch.current = e.touches.length === 1 ? e.touches[0] : null; }}
      onTouchCancel={() => { touch.current = null; }}
      onTouchEnd={e => {
        const start = touch.current;
        touch.current = null;
        if (!start) return;
        const end = e.changedTouches[0];
        const dx = Math.abs(end.clientX - start.clientX);
        if (dx > 48 && dx > Math.abs(end.clientY - start.clientY) * 1.5) advance();
      }}>
      <div className={styles.slide} inert={current !== 0} role="group" aria-label={`1 of ${count} · Print shop`}>
        {children}
      </div>
      <div className={styles.slide} inert={current !== 1} role="group" aria-label={`2 of ${count} · VELA Vectorizer Pro`}>
        <VectorizerBanner falcon={pilotEnabled ? step >= count : step === 0 || step > count} onVectorize={onVectorize} />
      </div>
      {pilotEnabled && (
        <div className={styles.slide} inert={current !== 2} role="group" aria-label="3 of 3 · Separate Art">
          <SeparateArtBanner />
        </div>
      )}
    </div>
    <div className={styles.dots}>
      {slideNames.map((name, index) => (
        <button key={name} type="button" aria-label={`Show ${name}`}
          aria-current={index === current ? "true" : undefined}
          onClick={() => setStep(step - current + index)} />
      ))}
    </div>
  </>;
}

export default function PrintShopSpotlight({ onVectorize }) {
  const [open, setOpen] = useState(false);
  const [shop, setShop] = useState(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let active = true;
    let timer;
    async function refresh() {
      const next = await communityFetch('/api/shop-applications')
        .then(res => res.json()).then(data => data.shop).catch(() => null);
      if (!active) return;
      setShop(next);
      const remaining = next ? Date.parse(next.ends_at) - Date.now() : Infinity;
      timer = setTimeout(() => {
        if (next && Date.parse(next.ends_at) <= Date.now()) setShop(null);
        refresh();
      }, Math.min(300000, Math.max(1000, remaining)));
    }
    refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [version]);
  const apply = <button type="button" className={shop ? styles.secondary : styles.primary}
    onClick={() => setOpen(true)}>Get Featured <ArrowUpRight size={16} aria-hidden="true" /></button>;
  return (
    <aside className={styles.spotlight} aria-label="Workspace highlights" aria-roledescription="carousel">
      <SpotlightCarousel onVectorize={onVectorize} dialogOpen={open}>
        {shop ? <ShopBanner shop={shop}>{apply}</ShopBanner> : <div className={styles.banner}>
          <div className={styles.copy}>
            <h2 id="print-shop-title">Feature your print shop</h2>
            <p>Show your work to designers looking for a printing partner.</p>
            <div className={styles.actions}>
              {apply}
              <a href="https://web.facebook.com/profile.php?id=61562539277199" target="_blank" rel="noopener noreferrer"
                className={styles.secondary}>Visit us on Facebook</a>
            </div>
          </div>
          <div className={styles.collage} aria-hidden="true">
            <img className={styles.jersey} src={`${sample}-jersey.webp`} alt="" />
            <img className={styles.marlin} src={`${sample}-marlin.webp`} alt="" />
            <img className={styles.crest} src={`${sample}-crest.webp`} alt="" />
            <img className={styles.detail} src={`${sample}-fabric.webp`} alt="" />
          </div>
        </div>}
      </SpotlightCarousel>
      {open && <ShopApplication onClose={() => setOpen(false)} onChange={() => setVersion(n => n + 1)} />}
    </aside>
  );
}

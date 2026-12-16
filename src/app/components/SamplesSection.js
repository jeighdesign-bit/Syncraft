"use client";

import { memo } from "react";
import { pilotEnabled } from "@/lib/objectLayers/review.mjs";
import LogoExampleCarousel from "./LogoExampleCarousel";
import SeparateArtShowcase from "./SeparateArtShowcase";
import FeatureGallery from "./FeatureGallery";
import styles from "./SamplesSection.module.css";

const SamplesSection = memo(function SamplesSection({ onTrySeparateArt }) {
  return (
    <div id="samples-section" className={styles.showcaseWrapper}>
      {pilotEnabled && <SeparateArtShowcase onTry={onTrySeparateArt} />}
      <FeatureGallery />
      <LogoExampleCarousel />
    </div>
  );
});

export default SamplesSection;

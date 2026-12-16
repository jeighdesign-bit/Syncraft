"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Crop, ImageIcon, PenTool, Shirt, ZoomIn, ZoomOut } from "lucide-react";
import styles from "./ArtworkComparison.module.css";

const ravens = "/samples/featured-garments/ravens-esports";
const falcon = "/samples/logo-studio/falcon";
const hornets = "/samples/samples%20sa%20universal/Syncraft_Untitled_Design";

// The artwork shifts when the fabric is flattened. Match the same feature
// using a center and crop width in percentages of each original file.
const samples = [
  {
    label: "Garment", icon: Shirt, subject: "Ravens Esports wolf",
    source: { src: `${ravens}-original.webp`, x: 50, y: 60, width: 96, size: "156 × 312 px" },
    result: { src: `${ravens}-upscaled.webp`, x: 50, y: 56, width: 86, size: "893 × 1,600 px" },
    reference: "A wolf printed on a Ravens Esports polo.",
    crop: "The eye and fur look blurry up close.",
    output: "Sharp outlines define the eye and each tuft of fur.",
  },
  {
    label: "Logo", icon: PenTool, subject: "Purple and gold falcon logo",
    source: { src: `${falcon}-raster.jpg`, x: 50, y: 50, width: 97, size: "64 × 64 px" },
    result: { src: `${falcon}-vector.svg`, x: 50, y: 50, width: 97, size: "Editable SVG" },
    reference: "A small JPEG of a falcon logo.",
    crop: "The beak and feather edges blur when enlarged.",
    output: "Editable vector paths keep the curves sharp at any size.",
  },
  {
    label: "Printed Artwork", icon: ImageIcon, subject: "Green Hornets emblem",
    source: { src: `${hornets}_Reference.webp`, x: 48, y: 54, width: 63, size: "778 × 620 px" },
    result: { src: `${hornets}_Upscaled.webp`, x: 50, y: 51, width: 55, size: "1,400 × 933 px" },
    reference: "The Green Hornets emblem on a fabric banner.",
    crop: "Fabric folds cast shadows across the letters.",
    output: "The letters stand out against a flat, even background.",
  },
];

function Detail({ image, subject, result = false, zoom, onZoom }) {
  const Icon = zoom === 1 ? ZoomIn : ZoomOut;
  return (
    <button type="button" className={styles.detail} onClick={onZoom}
      aria-label={`Zoom ${zoom === 1 ? "in on" : "out of"} both details from the ${result ? "Syncraft result" : "standard crop"}`}>
      <img src={image.src} alt={`${subject}, ${result ? "Syncraft output" : "original crop"}`}
        style={{ width: `${10000 * zoom / image.width}%`, transform: `translate(-${image.x}%, -${image.y}%)` }}
        loading="lazy" draggable={false} />
      <span className={styles.zoom} aria-hidden="true"><Icon size={15} /></span>
    </button>
  );
}

export default function ArtworkComparison() {
  const [sample, setSample] = useState(samples[0]);
  const [zoom, setZoom] = useState(1);
  const container = useRef(null);
  const { source, result, subject } = sample;
  const toggleZoom = () => setZoom(value => value === 1 ? 2 : 1);

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      entry.target.dataset.comparisonVisible = String(entry.isIntersecting);
    });
    observer.observe(container.current);
    return () => observer.disconnect();
  }, []);

  return (
    <section ref={container} className={styles.comparison} aria-labelledby="comparison-heading">
      <div className={styles.header}>
        <h3 id="comparison-heading">Same design. <span>Different results.</span></h3>
        <div role="group" aria-label="Compare artwork samples" className={styles.options}>
          {samples.map(item => (
            <button key={item.label} type="button" aria-pressed={item === sample}
              onClick={() => setSample(item)}>
              <item.icon size={15} aria-hidden="true" />{item.label}
            </button>
          ))}
        </div>
      </div>
      <div className={styles.grid} aria-live="polite">
        <figure className={styles.original}>
          <div className={styles.reference}>
            <img src={source.src} className={styles.backdrop} alt="" loading="lazy" />
            <div className={styles.photo}>
              <img src={source.src} alt={subject} loading="lazy" />
              <span className={styles.target} style={{ left: `${source.x}%`, top: `${source.y}%`, width: `${source.width / zoom}%` }} />
            </div>
          </div>
          <figcaption>
            <h4><ImageIcon aria-hidden="true" />Original reference</h4>
            <p>{sample.reference}</p>
            <span className={styles.tag}>{source.size}</span>
          </figcaption>
        </figure>
        <figure>
          <Detail image={source} subject={subject} zoom={zoom} onZoom={toggleZoom} />
          <figcaption>
            <h4><Crop aria-hidden="true" />Standard crop</h4>
            <p>{sample.crop}</p>
            <span className={styles.tag}>Raster crop</span>
          </figcaption>
        </figure>
        <figure className={styles.result}>
          <Detail image={result} subject={subject} zoom={zoom} onZoom={toggleZoom} result />
          <figcaption>
            <h4><Check aria-hidden="true" />Syncraft PRO</h4>
            <p>{sample.output}</p>
            <span className={styles.tag}>{result.size}</span>
          </figcaption>
        </figure>
      </div>
    </section>
  );
}

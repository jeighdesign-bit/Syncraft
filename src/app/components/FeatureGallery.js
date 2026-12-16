"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { ArrowRight, Layers, ScanLine, WandSparkles } from "lucide-react";
import { pilotEnabled } from "@/lib/objectLayers/review.mjs";
import { UNIVERSAL_AVAILABLE } from "@/lib/universalAvailability.mjs";
import SectionBadge from "./SectionBadge";
import styles from "./FeatureGallery.module.css";

const garment = "/samples/featured-garments/ashok-royals";
const print = "/samples/samples%20sa%20universal/Syncraft_Untitled_Design";
const studio = "/samples/logo-studio";
const mascot = "/images/logo-examples/studio-mascot-taigro.webp";
const train = "/samples/separate-art/crazy-train";

const categories = [
  {
    id: "extraction",
    label: "Extraction",
    icon: ScanLine,
    tools: [
      {
        title: "Garment Extraction",
        description: "Recover a flat pattern from a jersey photo, with the lettering and team emblems in place.",
        before: { src: `${garment}-original.webp`, alt: "Ashok Royals polo with a printed collar", style: "jersey" },
        after: { src: `${garment}-extracted.webp`, alt: "Flat teal and gold jersey design", style: "jersey" },
      },
      {
        title: "Logo Extraction",
        description: "Isolate a small emblem from a busy design so you can reuse it on another piece.",
        before: { src: "/samples/separate-art/solar/original.webp", alt: "Solar design with a sun emblem", style: "solar" },
        after: { src: "/samples/separate-art/solar/sun.webp", alt: "Sun emblem on its own", style: "emblem" },
      },
      {
        title: "Universal Extraction",
        unavailable: !UNIVERSAL_AVAILABLE,
        description: "Recover artwork from a photo of a printed item, including banners, flags, and signs.",
        before: { src: `${print}_Reference.webp`, alt: "Green Hornets design on folded fabric" },
        after: { src: `${print}_Upscaled.webp`, alt: "Recovered Hornets artwork" },
      },
    ],
  },
  {
    id: "create",
    label: "Create & Edit",
    icon: WandSparkles,
    tools: [
      {
        title: "Logo Studio",
        description: "Start with a sketch, photo, or text prompt and explore different logo styles.",
        before: { src: `${studio}/phone-mascot-sketch.webp`, alt: "Hand-drawn phone character" },
        after: { src: `${studio}/phone-mascot-v1.webp`, alt: "Finished phone mascot logo" },
      },
      {
        title: "AI Edit",
        description: "Describe a change to your artwork, like a new color palette or a different lettering style.",
        before: { src: "/images/logo-examples/studio-darkmen-burgundy-ivory.webp", alt: "Ivory lettering on burgundy", caption: "Style 1" },
        after: { src: "/images/logo-examples/studio-darkmen-cobalt-silver.webp", alt: "Silver lettering on cobalt", caption: "Style 2" },
      },
      {
        title: "Background Removal",
        description: "Remove the background and save a transparent PNG to place over a new color or design.",
        before: { src: "/images/logo-styles/streetwear-sonder.png", alt: "Sonder lettering on black", style: "solid" },
        after: { src: "/images/logo-styles/streetwear-sonder-transparent.png", alt: "Sonder lettering on a transparency grid", style: "transparent" },
      },
    ],
  },
  {
    id: "export",
    label: "Enhance & Export",
    icon: Layers,
    tools: [
      {
        title: "Image Upscaling",
        description: "Enlarge a small image for a bigger print while keeping details like fur and outlines clear.",
        before: { src: mascot, alt: "Low-resolution tiger mascot example", style: "lowResolution", caption: "Low resolution" },
        after: { src: mascot, alt: "Tiger mascot at full resolution", caption: "High resolution" },
      },
      {
        title: "Vectorizer",
        description: "Convert a pixel image to editable SVG paths that stay sharp as you resize the artwork.",
        before: { src: `${studio}/falcon-raster.jpg`, alt: "Low-resolution falcon logo" },
        after: { src: `${studio}/falcon-vector.svg`, alt: "Falcon logo with smooth vector outlines" },
      },
      ...(pilotEnabled ? [{
        title: "Separate Art",
        description: "Split a flat design into individual objects and export a layered PSD for Photoshop.",
        before: { src: `${train}/original.webp`, alt: "Crazy Train poster" },
        after: { style: "layers", alt: "Title, locomotive, flames, and background on separate layers" },
      }] : []),
    ],
  },
];

function Example({ image, caption }) {
  return (
    <figure>
      <div className={`${styles.frame} ${styles[image.style] || ""}`}>
        {image.style === "layers" ? (
          <div role="img" aria-label={image.alt} className={styles.stack}>
            {["base", "flames", "train", "title"].map(file => (
              <img key={file} src={`${train}/${file}.webp`} alt="" loading="lazy" />
            ))}
          </div>
        ) : image.style === "lowResolution" ? (
          <Image src={image.src} width={48} height={48} alt={image.alt} />
        ) : (
          <Image src={image.src} alt={image.alt} fill
            sizes={image.style === "emblem" ? "514px" : "(max-width: 640px) 40vw, 160px"} />
        )}
      </div>
      <figcaption>{image.caption || caption}</figcaption>
    </figure>
  );
}

function ToolCards({ tools }) {
  const track = useRef(null);
  const [current, setCurrent] = useState(0);

  function syncPosition(event) {
    const { scrollLeft, scrollWidth, clientWidth } = event.currentTarget;
    const distance = scrollWidth - clientWidth;
    setCurrent(distance > 0 ? Math.round(scrollLeft / distance * (tools.length - 1)) : 0);
  }

  function showCard(index) {
    const row = track.current;
    row.scrollTo({ left: (row.scrollWidth - row.clientWidth) * index / (tools.length - 1) });
  }

  return (
    <>
      <div className={styles.grid} ref={track} onScroll={syncPosition}>
        {tools.map(tool => (
          <article className={styles.card} key={tool.title}>
            <div className={styles.comparison}>
              <Example image={tool.before} caption="Before" />
              <ArrowRight size={16} strokeWidth={1.8} aria-hidden="true" />
              <Example image={tool.after} caption="After" />
            </div>
            <div className={styles.copy}>
              <h3>{tool.title}</h3>
              {tool.unavailable && <span className={styles.status}>Temporarily unavailable</span>}
              <p>{tool.description}</p>
            </div>
          </article>
        ))}
      </div>
      <div className={styles.pagination} role="group" aria-label="Choose a tool to preview">
        {tools.map((tool, index) => (
          <button type="button" key={tool.title} aria-label={`Show ${tool.title}`}
            aria-current={index === current ? "true" : undefined} onClick={() => showCard(index)} />
        ))}
      </div>
    </>
  );
}

export default function FeatureGallery() {
  const [active, setActive] = useState(0);
  const gallery = useRef(null);
  const [visible, setVisible] = useState(false);

  function moveTab(event) {
    const count = categories.length;
    let next;
    switch (event.key) {
      case "ArrowLeft": next = (active + count - 1) % count; break;
      case "ArrowRight": next = (active + 1) % count; break;
      case "Home": next = 0; break;
      case "End": next = count - 1; break;
      default: return;
    }
    event.preventDefault();
    setActive(next);
    event.currentTarget.children[next].focus({ preventScroll: true });
  }

  useEffect(() => {
    const section = gallery.current;
    if (window.location.hash === "#features") section.scrollIntoView({ behavior: "instant" });
    // Keep the floating tour clear of the comparisons on smaller screens.
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(section);
    return () => observer.disconnect();
  }, []);

  return (
    <section ref={gallery} id="features" className={styles.gallery} aria-labelledby="features-title" data-art-visible={visible}>
      <header className={styles.intro}>
        <SectionBadge>Workspace tools</SectionBadge>
        <h2 id="features-title">What can you do <span>with Syncraft?</span></h2>
        <p>See how each tool works, from recovering a jersey design to preparing a layered Photoshop file.</p>
      </header>
      <div className={styles.tabs} role="tablist" aria-label="Tool categories" onKeyDown={moveTab}>
        {categories.map(({ id, label, icon: Icon }, index) => (
          <button type="button" role="tab" key={id} id={`tools-tab-${id}`} aria-controls={`tools-panel-${id}`}
            aria-selected={active === index} tabIndex={active === index ? 0 : -1} onClick={() => setActive(index)}>
            <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>
      {categories.map(({ id, tools }, index) => (
        <div role="tabpanel" key={id} id={`tools-panel-${id}`} aria-labelledby={`tools-tab-${id}`}
          className={styles.panel} hidden={active !== index} tabIndex={0}>
          {active === index && <ToolCards tools={tools} />}
        </div>
      ))}
    </section>
  );
}

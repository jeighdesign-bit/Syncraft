"use client";

import { useEffect, useRef, useState } from "react";
import SectionBadge from "./SectionBadge";
import ArtworkComparison from "./ArtworkComparison";
import styles from "./WhySyncraft.module.css";

const statement = [
  { text: "A typical AI generator gives you a flat image. Syncraft turns it into" },
  { text: "artwork you can edit and print.", highlight: true },
  { text: "Our specialized models separate logos and lettering into layers and trace clean vectors that stay sharp from a chest badge to a full jersey print." },
];

export default function WhySyncraft() {
  const section = useRef(null);
  const heading = useRef(null);

  const [litWords, setLitWords] = useState(0);
  const wordCount = statement.reduce((total, part) => total + part.text.split(" ").length, 0);

  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const scrollContainer = section.current.closest(".start-screen-container");
    let frame = null;

    const paint = () => {
      frame = null;
      const rect = heading.current.getBoundingClientRect();
      const viewport = scrollContainer?.clientHeight || window.innerHeight;
      const viewportTop = scrollContainer?.getBoundingClientRect().top || 0;
      // Finish the reveal by the time the headline is centered.
      const distance = viewport * .38 + rect.height * .5;
      const progress = preference.matches ? 1 : Math.max(0, Math.min(1, (viewportTop + viewport * .88 - rect.top) / distance));
      setLitWords(Math.ceil(progress * wordCount));
    };
    const schedule = () => {
      if (frame === null) frame = window.requestAnimationFrame(paint);
    };
    const observer = new IntersectionObserver(schedule, { root: scrollContainer });
    observer.observe(heading.current);
    scrollContainer?.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    preference.addEventListener("change", schedule);
    paint();
    return () => {
      observer.disconnect();
      scrollContainer?.removeEventListener("scroll", schedule);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      preference.removeEventListener("change", schedule);
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [wordCount]);

  let offset = 0;

  return (
    <section ref={section} className={styles.section} aria-labelledby="why-syncraft-title">
      <SectionBadge>Syncraft Model</SectionBadge>
      <h2 ref={heading} id="why-syncraft-title" className={styles.statement}>
        {statement.map(part => {
          const words = part.text.split(" ");
          const start = offset;
          offset += words.length;
          const highlight = 100 * Math.max(0, Math.min(words.length, litWords - start)) / words.length;
          return (
            <span key={part.text} data-mark={part.highlight ? "" : undefined}
              className={part.highlight ? styles.mark : undefined}
              style={part.highlight ? { "--mark-width": `${highlight}%` } : undefined}>
              {words.map((word, wordIndex) => (
                <span key={`${word}-${wordIndex}`}><span data-word="" data-lit={start + wordIndex < litWords} className={styles.word}>{word}</span>{" "}</span>
              ))}
            </span>
          );
        })}
      </h2>
      <p className={styles.intro}>Export a layered PSD for Photoshop or an SVG for Illustrator. To create an AI file, open the SVG in Illustrator and save it as AI. PNG, JPG, and ZIP exports are available in supported workflows.</p>
      <ArtworkComparison />
    </section>
  );
}

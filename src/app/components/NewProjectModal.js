"use client";

import { CREDIT_COST } from '@/lib/pricing';
import CreditAmount from '@/components/CreditAmount';
import { memo, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ChevronRight, X } from "lucide-react";
import { UNIVERSAL_AVAILABLE, UNIVERSAL_UNAVAILABLE_MESSAGE, isUniversalTraceType } from "@/lib/universalAvailability.mjs";
import styles from "./NewProjectModal.module.css";

function CategoryCard({ title, description, credits, disabled = false, onClick, children }) {
  return (
    <button
      type="button"
      className={styles.categoryCard}
      onClick={() => { if (!disabled) onClick?.(); }}
      disabled={disabled}
      aria-label={`${title}, ${disabled ? 'Unavailable' : `${credits} credits`}`}
    >
      {children}
      <span className={styles.featureTitle}>{title}</span>
      <span className={styles.featureDescription}>{description}</span>
      <span className={styles.creditBadge}>{disabled ? 'Unavailable' : <CreditAmount amount={credits} />}</span>
      {!disabled && <ChevronRight className={styles.next} size={17} strokeWidth={1.8} aria-hidden="true" />}
    </button>
  );
}

function SourceThumbnail({ file }) {
  const image = useRef(null);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    image.current.src = url;
    image.current.hidden = false;
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return <img ref={image} className={styles.thumbnail} alt="" decoding="async"
    onError={event => { event.currentTarget.hidden = true; }} />;
}

// The same sample in both modes makes the artwork that changes easy to spot.
function JerseySample({ keepArtwork }) {
  return (
    <svg className={styles.jersey} viewBox="0 0 56 56" aria-hidden="true">
      <path fill="#183681" d="M19 4Q28 8 37 4L47 8 55 21 45 27 42 22V51Q28 54 14 51V22L11 27 1 21 9 8Z" />
      <path fill="#3474eb" d="M9 8 19 4 14 22 11 27 1 21ZM47 8 37 4 42 22 45 27 55 21ZM14 36 42 16V26L14 46ZM14 50 42 30V38L22 52 14 51Z" />
      <path fill="#74defc" d="M14 32 36 19 14 36ZM42 27 19 44 42 31ZM3 18 12 24 11 26 2 20ZM53 18 44 24 45 26 54 20Z" />
      <path fill="#0c1c42" d="M19 4Q28 8 37 4Q36 10 28 13Q20 10 19 4Z" />
      <path fill="none" stroke="#a5edff" strokeWidth="1.5" d="M19 4Q20 10 28 13Q36 10 37 4" />
      {keepArtwork && <g fill="#fff" stroke="#0c1c42" strokeWidth="1.6" paintOrder="stroke">
        <path d="M33 15H39V18L36 21 33 18Z" />
        <path fillRule="evenodd" d="M19 25 21 23H26L28 25V36L26 38H21L19 36ZM22 26V35H25V26Z" />
        <path d="M29 23H38V26L34 38H30L35 26H29Z" />
      </g>}
    </svg>
  );
}

function TraceOptionCard({ value, current, onChange, title, description, children }) {
  return (
    <label className={`${styles.optionCard} ${current === value ? styles.optionCardActive : ""}`}>
      {children}
      <span className={styles.optionCopy}>
        <span className={styles.optionTitle}>{title}</span>
        <span className={styles.optionDescription}>{description}</span>
      </span>
      <input className={styles.optionRadio} type="radio" name="extraction-mode" value={value}
        checked={current === value} onChange={() => onChange(value)} />
    </label>
  );
}

const NewProjectModal = memo(function NewProjectModal({
  show,
  projectName,
  setProjectName,
  traceType,
  setTraceType,
  isUploading,
  onClose,
  onSelectImage,
  onSelectBgRemover,
  initialCategory = null,
  selectedImage = null,
}) {
  const initialUnavailable = !UNIVERSAL_AVAILABLE && isUniversalTraceType(initialCategory);
  const [step, setStep] = useState(initialCategory && !initialUnavailable ? "details" : "category");
  const [category, setCategory] = useState(initialUnavailable ? null : initialCategory);
  const categoryUnavailable = !UNIVERSAL_AVAILABLE && isUniversalTraceType(category);
  const visibleStep = categoryUnavailable ? "category" : step;
  const createUnavailable = !UNIVERSAL_AVAILABLE && (categoryUnavailable || isUniversalTraceType(traceType));
  const panel = useRef(null);

  useEffect(() => {
    if (!show) return;
    const trigger = document.activeElement;
    panel.current.focus({ preventScroll: true });
    return () => trigger?.focus({ preventScroll: true });
  }, [show, visibleStep]);

  if (!show) return null;

  const handleCategorySelect = (cat) => {
    if (!UNIVERSAL_AVAILABLE && isUniversalTraceType(cat)) return;
    setCategory(cat);
    if (cat === "bg_remover") {
      // Skip details step — trigger file upload immediately
      onSelectBgRemover?.();
      handleClose();
      return;
    }
    if (cat === "logo") {
      setTraceType("logo");
    } else if (cat === "universal") {
      // Preserve the reference by default. Background-only is destructive and
      // should require an explicit user choice.
      setTraceType("universal_preserve");
    } else {
      setTraceType("mockup_erase");
    }
    setStep("details");
  };

  const handleBack = () => {
    setStep("category");
    setCategory(null);
  };

  const handleClose = () => {
    setStep("category");
    setCategory(null);
    onClose();
  };

  const handleSelectImage = () => {
    if (isUploading || createUnavailable) return;
    onSelectImage?.();
  };

  const handleKeys = (event) => {
    if (event.key === "Escape") {
      handleClose();
      return;
    }
    if (event.key !== "Tab") return;
    const controls = event.currentTarget.querySelectorAll("button:enabled, input:enabled:not([type=radio]), input:checked");
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (event.shiftKey ? event.target === first || event.target === event.currentTarget : event.target === last) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  };

  return (
    <div className="modal-overlay" onClick={handleClose}>
      <div ref={panel} tabIndex={-1} role="dialog" aria-modal="true"
        aria-labelledby={visibleStep === "details" ? "trace-title" : "tool-title"}
        onKeyDown={handleKeys}
        className={`modal-content ${styles.projectModal} ${visibleStep === "category" ? styles.categoryModal : styles.detailsModal}`}
        onClick={(e) => e.stopPropagation()}
        style={{
          position: "relative",
          width: visibleStep === "category" ? 572 : 520,
          "--detail-accent": category === "logo" ? "#b8a7ff" : undefined,
        }}
      >

        <button
          type="button"
          aria-label="Close new project dialog"
          className={styles.modalCloseButton}
          onClick={handleClose}
        >
          <X size={18} />
        </button>

        {visibleStep === "category" && (
          <>
            <header className={styles.detailsHeader}>
              {selectedImage && <SourceThumbnail file={selectedImage} />}
              <div className={styles.headingCopy}>
                <h2 id="tool-title" className={styles.detailsTitle}>Choose a tool</h2>
                {selectedImage && <p className={styles.selectedImageName} title={selectedImage.name}>{selectedImage.name}</p>}
              </div>
            </header>
            <div className={styles.featureList}>
              <CategoryCard
                title="Garment Extraction"
                description="Extract flat artwork from a shirt or jersey."
                credits={CREDIT_COST.trace}
                onClick={() => handleCategorySelect("garment")}
              >
                <span className={styles.garmentSample} aria-hidden="true"><JerseySample keepArtwork /></span>
              </CategoryCard>
              <CategoryCard
                title="Universal Extraction"
                description={UNIVERSAL_AVAILABLE ? "Recover designs from banners, labels or packaging." : UNIVERSAL_UNAVAILABLE_MESSAGE}
                credits={CREDIT_COST.universal}
                disabled={!UNIVERSAL_AVAILABLE}
                onClick={() => handleCategorySelect("universal")}
              >
                <svg viewBox="0 0 56 56" aria-hidden="true" className={styles.posterSample}>
                  <g transform="rotate(-9 28 28)">
                    <path fill="#b85736" d="M16 12H47V49H16Z" />
                    <path fill="#ffe1ad" d="M11 7H42V45H11Z" />
                    <path fill="#ffab58" d="M13 9H40V43H13Z" />
                    <circle cx="29" cy="21" r="8" fill="#fff1cc" />
                    <path fill="#ee6339" d="M13 27 20 20 31 31 40 25V43H13Z" />
                    <path fill="#712c38" d="M13 36 22 28 26 30 36 20 40 24V43H13Z" />
                    <path stroke="#ffe1ad" strokeWidth="1.5" d="M16 38H34M16 41H27" />
                  </g>
                </svg>
              </CategoryCard>
              <CategoryCard
                title="Logo Extraction"
                description="Trace logos and wordmarks into editable vectors."
                credits={CREDIT_COST.trace}
                onClick={() => handleCategorySelect("logo")}
              >
                <svg viewBox="0 0 56 56" aria-hidden="true" className={styles.logoSample}>
                  <path fill="#ae92ff" d="M8 13 26 22 32 32 28 41 24 34 15 29 12 23 24 29 22 26 11 20Z" />
                  <path fill="#eee6ff" d="M21 16 34 10Q37 9 39 12L45 13 48 18 40 17 32 29 28 22 33 16 29 18Z" />
                  <path fill="#9773ed" d="M39 22 47 19 35 40 25 46Z" />
                  <path fill="none" stroke="#e3d6ff" strokeWidth="1.2" d="M8 13 26 22 32 32" />
                  <path fill="#fff" stroke="#6943c5" d="M6 11h4v4H6ZM24 20h4v4h-4ZM30 30h4v4h-4Z" />
                </svg>
              </CategoryCard>
              <CategoryCard
                title="Background Remover"
                description="Cut out the subject and save a transparent PNG."
                credits={CREDIT_COST.removeBg}
                onClick={() => handleCategorySelect("bg_remover")}
              >
                <svg viewBox="0 0 56 56" aria-hidden="true" className={styles.cutoutSample}>
                  <g transform="rotate(-15 28 28)">
                    <path d="M7 21Q9 16 13 20Q18 26 23 20L26 16 37 27Q40 30 47 31Q51 32 51 39Q50 42 41 42H8Q5 41 6 36Z" fill="#f6f3ed" />
                    <path d="M7 23 13 23 19 29 30 22 35 27 24 35H6ZM37 33Q40 30 47 31L50 34 42 36Z" fill="#ff6854" />
                    <path fill="#923b38" d="M6 33H17L21 36H6ZM12 25 18 31H12Z" />
                    <path stroke="#413433" strokeWidth="1.6" strokeLinecap="round" d="M26 24 29 21M29 27 32 24M32 30 35 27" />
                    <path d="M6 39H39Q47 39 51 36V39Q50 42 41 42H8Z" fill="#c6c3c4" />
                  </g>
                </svg>
              </CategoryCard>
            </div>
          </>
        )}

        {visibleStep === "details" && (
          <>
            <header className={styles.detailsHeader}>
              {selectedImage && <SourceThumbnail file={selectedImage} />}
              <div className={styles.headingCopy}>
                <h2 id="trace-title" className={styles.detailsTitle}>
                  {category === "logo" ? "Logo / Wordmark Trace" : category === "universal" ? "Universal Extraction" : "Garment Trace"}
                </h2>
                {selectedImage && <p className={styles.selectedImageName} title={selectedImage.name}>{selectedImage.name}</p>}
              </div>
            </header>

            <div className={styles.formGroup}>
              <label className={styles.fieldLabel} htmlFor="trace-project-name">Project name</label>
              <input
                id="trace-project-name"
                type="text"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                className={styles.projectInput}
                placeholder="e.g. Guardians Jersey 2025"
              />
            </div>

            {(category === "garment" || category === "universal") && (
              <fieldset className={styles.modeGroup}>
                <legend className={styles.fieldLabel}>Extraction mode</legend>
                <div className={styles.optionList}>
                  {category === "garment" ? <>
                    <TraceOptionCard
                      value="mockup_erase"
                      current={traceType}
                      onChange={setTraceType}
                      title="Pattern only"
                      description="Remove names, numbers, and logos."
                    >
                      <JerseySample />
                    </TraceOptionCard>
                    <TraceOptionCard
                      value="mockup_preserve"
                      current={traceType}
                      onChange={setTraceType}
                      title="Keep all artwork"
                      description="Keep the pattern, lettering, numbers, and logos."
                    >
                      <JerseySample keepArtwork />
                    </TraceOptionCard>
                  </> : <>
                    <TraceOptionCard
                      value="universal_preserve"
                      current={traceType}
                      onChange={setTraceType}
                      title="Keep All Artwork (Recommended)"
                      description={<>Preserves visible text, logos, graphics, textures, and patterns while preparing a clean flat result. Starts at <CreditAmount amount={CREDIT_COST.universal} /> for 1K.</>}
                    />
                    <TraceOptionCard
                      value="universal_erase"
                      current={traceType}
                      onChange={setTraceType}
                      title="Extract Background / Pattern Only"
                      description={<>Intentionally removes all text and logos while preserving only the visible background or pattern. Starts at <CreditAmount amount={CREDIT_COST.universal} /> for 1K.</>}
                    />
                  </>}
                </div>
              </fieldset>
            )}

            {category === "logo" && (
              <div className={styles.infoPanel}>
                <p>
                  Works for <strong>icons, emblems, combined logos, and text-only wordmarks.</strong> All text and colors will be preserved exactly as in the reference.
                </p>
              </div>
            )}

            <footer className={styles.actions}>
              <button type="button" className={styles.backButton} onClick={handleBack}>
                <ArrowLeft size={15} aria-hidden="true" /> Back
              </button>
              <button type="button" className={styles.cancelButton} onClick={handleClose}>Cancel</button>
              <button type="button" className={styles.createButton} onClick={handleSelectImage} disabled={isUploading || createUnavailable}>
                {isUploading ? "Uploading…" : selectedImage ? "Create Project" : "Select Image & Create"}
                {!isUploading && <ArrowRight size={16} aria-hidden="true" />}
              </button>
            </footer>
            {createUnavailable && <p role="status" className={styles.unavailableMessage}>{UNIVERSAL_UNAVAILABLE_MESSAGE}</p>}
          </>
        )}
      </div>
    </div>
  );
});

export default NewProjectModal;

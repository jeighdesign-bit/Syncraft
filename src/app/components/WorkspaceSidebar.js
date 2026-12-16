"use client";

import CreditAmount from '@/components/CreditAmount';
import Link from "next/link";
import { ChevronDown, FileText, FolderOpen, Image, ImagePlus, Layers2, LayoutDashboard, Menu, PenTool, ScanLine, Scissors, Send, Shirt, ShoppingBag, Spline } from "lucide-react";
import ResponsivePanel from "@/components/ResponsivePanel";
import AccountCreditMenu from "@/components/AccountCreditMenu";
import FloatingPromoVideo from "./FloatingPromoVideo";
import WorkspaceWordmark from "./WorkspaceWordmark";
import { UNIVERSAL_AVAILABLE, isUniversalTraceType } from "@/lib/universalAvailability.mjs";
import { pilotEnabled, SEPARATE_ART_TOOL } from "@/lib/objectLayers/review.mjs";
import { VECTORIZER_WORKSPACE } from "@/lib/recraftVectorizer.mjs";
import styles from "./WorkspaceSidebar.module.css";

function LogoExtractionIcon({ size, strokeWidth, ...props }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M7 2H4a2 2 0 0 0-2 2v3m15-5h3a2 2 0 0 1 2 2v3M2 17v3a2 2 0 0 0 2 2h3m10 0h3a2 2 0 0 0 2-2v-3" />
      <path d="M12 5 18 7.5V12c0 3.3-3 5.6-6 7-3-1.4-6-3.7-6-7V7.5Z" />
    </svg>
  );
}

const features = [
  { label: "Garment Extraction", icon: Shirt, action: "garment" },
  { label: "Logo Extraction", icon: LogoExtractionIcon, action: "logo-trace" },
  { label: "Universal Extraction", icon: ScanLine, action: "universal" },
  { label: "Logo Studio", icon: PenTool, action: "logo", isNew: true },
  { label: "Image Upscaling", icon: Image, action: "upscale" },
  { label: "Background Removal", icon: Scissors, action: "background" },
  { label: "Vectorizer", icon: Spline, action: VECTORIZER_WORKSPACE, isNew: true },
  ...(pilotEnabled ? [{ label: "Separate Art", icon: Layers2, action: SEPARATE_ART_TOOL, isNew: true }] : []),
];

export default function WorkspaceSidebar({ onOpenFeature, onOpenCommunity, user, credits, onOpenTopUp, onSignOut, disabled = false, withoutHeader = false }) {
  return (
    <ResponsivePanel label="Tools" icon={Menu}>{({ close }) => <aside className={`${styles.sidebar}${withoutHeader ? ` ${styles.withoutHeader}` : ""}`} aria-label="Workspace sidebar">
      {withoutHeader && <Link href="/workspace" className={styles.brand} aria-label="Syncraft PRO workspace dashboard">
        <WorkspaceWordmark />
        <span className={styles.brandVersion}>PRO</span>
      </Link>}
      <nav className={styles.navigation} aria-label="Workspace features">
        <Link href="/workspace" className={styles.dashboardLink} aria-current="page">
          <LayoutDashboard size={17} strokeWidth={1.8} aria-hidden="true" />
          <span>Dashboard</span>
        </Link>
        <details open className={styles.workspaceSection}>
          <summary className={styles.sectionButton}>
            <FolderOpen size={17} strokeWidth={1.8} aria-hidden="true" />
            <span>Workspace</span>
            <ChevronDown size={14} strokeWidth={1.8} className={styles.sectionChevron} aria-hidden="true" />
          </summary>
          <div className={styles.featureList}>
            {features.map(({ label, icon: Icon, action, isNew }) => {
              const unavailable = !UNIVERSAL_AVAILABLE && isUniversalTraceType(action);
              return (
                <button
                  type="button"
                  key={label}
                  className={`${styles.featureButton}${unavailable ? ` ${styles.unavailableButton}` : ""}`}
                  onClick={() => { if (disabled || unavailable) return; close(); onOpenFeature(action); }}
                  disabled={disabled || unavailable}
                >
                  <Icon size={17} strokeWidth={1.65} aria-hidden="true" />
                  <span>{label}</span>
                  {unavailable && <span className={styles.unavailableBadge}>Unavailable</span>}
                  {isNew && <span className={styles.newBadge}>NEW</span>}
                </button>
              );
            })}
          </div>
        </details>
        <div className={styles.accountLinks} aria-label="More workspace links">
          <button type="button" className={styles.accountLink} aria-haspopup="dialog" disabled={disabled} onClick={() => { close(); onOpenCommunity(); }}><ImagePlus size={17} aria-hidden="true" />Submit Your Logo</button>
          <Link href="/store" className={styles.accountLink}><ShoppingBag size={17} aria-hidden="true" />Store</Link>
          <Link href="/terms" className={styles.accountLink}><FileText size={17} aria-hidden="true" />Legal &amp; policies</Link>
          <Link href="/feedback" className={styles.accountLink}><Send size={17} aria-hidden="true" />Request a feature</Link>
        </div>
        <div className={styles.promoVideo}>
          <p className={styles.promoTitle}>WORKSPACE GUIDE</p>
          <FloatingPromoVideo
            inline
            src="/videos/workspace-tour-v4.mp4"
          />
        </div>
      </nav>
      <div className={styles.accountArea}>
        {withoutHeader && <div className={styles.creditBalance}><div className="syncraft-header-control" aria-label={`${credits ?? "—"} credits`}><span className="syncraft-header-control__value"><CreditAmount amount={credits ?? "—"} unit={null} /></span><span className="syncraft-header-control__label">CREDITS</span></div></div>}
        <button type="button" className={styles.topUpButton} onClick={() => { close(); onOpenTopUp(); }}>
          Buy More Credits
        </button>
        <AccountCreditMenu
          placement="sidebar"
          user={user}
          credits={credits}
          onOpenTopUp={onOpenTopUp}
          onSignOut={onSignOut}
        />
      </div>
    </aside>}</ResponsivePanel>
  );
}

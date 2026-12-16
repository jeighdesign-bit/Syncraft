"use client";

import { useEffect, useState } from "react";
import styles from "./WorkspaceWordmark.module.css";

// One-off Christmas treatment, timed to Manila even for users abroad.
const start = Date.parse("2026-12-15T00:00:00+08:00");
const end = Date.parse("2027-01-01T00:00:00+08:00");

export default function WorkspaceWordmark({
  alt = "Syncraft",
  width = 112,
  height = 20,
  defaultSrc = "/logo.svg",
  className = "",
}) {
  const [festive, setFestive] = useState(false);

  useEffect(() => {
    const now = Date.now();
    if (now < start || now >= end) return;
    setFestive(true);
    const timer = setTimeout(() => setFestive(false), end - now);
    return () => clearTimeout(timer);
  }, []);

  return (
    <span className={`${styles.wordmark} ${className}`}>
      <img src={festive ? "/logo.svg" : defaultSrc} alt={alt} width={width} height={height} />
      {festive && (
        <svg className={styles.trim} viewBox="0 0 112 20" aria-hidden="true" focusable="false">
          <g transform="translate(8 1.3) rotate(-11)">
            <path fill="#e83840" d="M-9-1Q-8-6-11-7L-15-6C-13-10-8-14-3-14Q2-14 9-1Z" />
            <path fill="#ac1f31" d="M-15-6Q-10-12-5-10Q-8-9-6-3L-9-1Q-8-7-11-7Z" />
            <path fill="#ff6462" d="M-4-13Q0-14 5-5Q0-11-4-13" />
            <circle cx="-15" cy="-6" r="3.1" fill="#fff9ef" />
            <path d="M-9-2Q0-4 9-2" fill="none" stroke="#171717" strokeWidth="6" strokeLinecap="round" />
            <path d="M-9-2Q0-4 9-2" fill="none" stroke="#fff9ef" strokeWidth="4.2" strokeLinecap="round" />
          </g>
          <path fill="#ffda88" d="M120-13Q120-8 124-8Q120-8 120-3Q120-8 116-8Q120-8 120-13Z" />
          <path fill="#fff5dc" d="M110-9Q110-6 113-6Q110-6 110-3Q110-6 107-6Q110-6 110-9Z" />
          <circle fill="#ffda88" cx="128" cy="-4" r="1" />
        </svg>
      )}
    </span>
  );
}

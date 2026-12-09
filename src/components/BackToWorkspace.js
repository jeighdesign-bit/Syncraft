"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import styles from "./BackToWorkspace.module.css";

export default function BackToWorkspace({ href = "/workspace", children = "Back to Workspace", onNavigate }) {
  return <Link href={href} onNavigate={onNavigate} className={styles.link}>
    <ArrowLeft size={15} strokeWidth={1.8} aria-hidden="true" />
    <span>{children}</span>
  </Link>;
}

import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import styles from "./PrintShopSpotlight.module.css";

// Registered SOLAR artboards, back to front. Horizontal offsets use the preview width.
const solar = "/samples/separate-art/solar";
const layers = [
  ["sunset", -36, 0, -7],
  ["rays", -23, 13, -6],
  ["sides", -9, -3, -5],
  ["palms", 6, -6, -4],
  ["sun", 12, 5, -3],
  ["lettering", 33, 0, -2],
];

export default function SeparateArtBanner() {
  return (
    <div className={`${styles.banner} ${styles.separate}`}>
      <div className={styles.copy}>
        <h2>Separate Art</h2>
        <p>Split flat artwork into layers and export an editable PSD.</p>
        <Link href="/workspace/separate-art" className={styles.primary}>
          Try Separate Art <ArrowUpRight size={16} aria-hidden="true" />
        </Link>
      </div>
      <div className={styles.comparison} role="img"
        aria-label="The SOLAR design separates into a sunset, rays, side panels, palms, sun and lettering.">
        <div className={styles.original}>
          <img src={`${solar}/original.webp`} alt="" draggable={false} />
        </div>
        <div className={styles.layers}>
          {layers.map(([file, x, y, angle], i) => (
            <img key={file} src={`${solar}/${file}.webp`} alt="" draggable={false}
              style={{ "--offset": x + "cqw", "--lift": y + "%", "--tilt": angle + "deg", "--delay": i * 60 + "ms" }} />
          ))}
          <span>{layers.length} layers</span>
        </div>
      </div>
    </div>
  );
}

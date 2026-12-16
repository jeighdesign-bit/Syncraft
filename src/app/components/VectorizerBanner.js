import { ArrowUpRight } from "lucide-react";
import styles from "./PrintShopSpotlight.module.css";

// The selection overlays follow the wing and beak segments from the two SVGs.
const astra = {
  name: "ASTRA Athletic Club",
  source: "/images/logo-examples/studio-badge-astra.webp",
  svg: "/samples/logo-studio/astra-vector.svg",
  size: 2048,
  crop: "459 587 1130 564",
  outline: "M1124.49 899.29 C1253.95 829.30 1381.59 755.71 1511.69 686.51 L1461.52 790.62 L1228.88 928.24",
  handles: "M1253.95 829.30 L1124.49 899.29 M1511.69 686.51 L1381.59 755.71",
  anchors: [[1124.49,899.29], [1511.69,686.51], [1461.52,790.62], [1228.88,928.24]],
  points: [[1253.95,829.3], [1381.59,755.71]],
};
const falcon = {
  name: "Falcon",
  source: "/samples/logo-studio/falcon-raster.jpg",
  svg: "/samples/logo-studio/falcon-vector.svg",
  size: 1440,
  crop: "528 373 804 402",
  transform: "translate(-52 196)",
  outline: "M905 487 C1027 450 1085 439 1142 353 Q1157 342 1177 356 C1300 426 1308 530 1226 623",
  handles: "M1027 450 L905 487 M1085 439 L1142 353 M1177 356 L1300 426",
  anchors: [[905,487], [1142,353], [1177,356], [1226,623]],
  points: [[1027,450], [1085,439], [1300,426]],
};

export default function VectorizerBanner({ falcon: useFalcon, onVectorize }) {
  const art = useFalcon ? falcon : astra;
  const unit = art.size / 175;
  return (
    <div className={`${styles.banner} ${styles.vector}`}>
      <div className={styles.copy}>
        <h2>VELA Vectorizer Pro</h2>
        <p>Smoother curves. Sharper corners. Editable SVGs.</p>
        <button type="button" className={styles.primary} onClick={onVectorize}>
          Try Vectorizer <ArrowUpRight size={16} aria-hidden="true" />
        </button>
      </div>
      <div className={styles.comparison} key={art.name} role="img"
        aria-label={`${art.name} original logo and a close-up of its editable SVG paths`}>
        <div className={styles.original}>
          <img src={art.source} alt="" />
          <span>Original</span>
        </div>
        <div className={styles.detailView}>
          <svg viewBox={art.crop} preserveAspectRatio="xMidYMid slice" aria-hidden="true">
            <image href={art.svg} width={art.size} height={art.size} />
            <g transform={art.transform} stroke="#2272ff" fill="white" strokeWidth={unit * .42}>
              <path className={styles.outline} d={art.outline} pathLength="1" fill="none" />
              <g className={styles.nodes}>
                <path d={art.handles} fill="none" />
                {art.points.map(([x,y]) => <circle key={x} cx={x} cy={y} r={unit * .65} fill="#2272ff" />)}
                {art.anchors.map(([x,y]) => <rect key={x} x={x - unit} y={y - unit} width={unit * 2} height={unit * 2} />)}
              </g>
            </g>
          </svg>
          <span>SVG detail</span>
        </div>
      </div>
    </div>
  );
}

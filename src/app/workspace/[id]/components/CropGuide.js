import { Check, X } from "lucide-react";
import styles from "./CropModal.module.css";

const guides = {
  garment: [
    ["Torso only", "Frame the front or back from collar to hem.", [68, 14, 84, 111]],
    ["Sleeves included", "Keep sleeves and the space around them outside the box.", [34, 13, 152, 114]],
  ],
  logo: [
    ["Close fit", "Leave a narrow margin around the entire logo.", [63, 15, 94, 110]],
    ["Too much space", "A wide crop leaves less room for fine detail.", [18, 6, 184, 128]],
  ],
  universal: [
    ["Full design", "Include the edges of every visible printed panel.", [21, 18, 178, 104]],
    ["Missing details", "Keep connected panels and lettering in the frame.", [83, 43, 54, 52]],
  ],
};

function Sample({ type }) {
  if (type === "logo") return (
    <g strokeLinejoin="round">
      <path d="M71 28 110 21 149 28V71Q149 98 110 119Q71 98 71 71Z" fill="#183265" stroke="#a8ccff" strokeWidth="3" />
      <path d="M76 32 110 26 144 32V71Q144 94 110 113Q76 94 76 71Z" fill="none" stroke="#517bd6" />
      <path fill="#f5f8ff" d="M81 43 111 59 119 49 136 49 124 56 111 95 101 72 87 63 102 66 85 54 102 60Z" />
      <path fill="#76b2ff" d="M134 61 120 68 116 82 129 72 120 75Z" />
    </g>
  );
  if (type === "universal") return (
    <g>
      <rect x="27" y="24" width="166" height="92" rx="2" fill="#172e5b" />
      <path fill="#306ad1" d="M27 24H80L27 89ZM193 116H140L193 51Z" />
      <path fill="#8bc5ff" d="M27 79 72 24H80L27 84ZM193 61 148 116H140L193 56Z" />
      <path d="M110 44 114 53 124 54 116 61 119 71 110 65 101 71 104 61 96 54 106 53Z" fill="#fafaff" />
      <text x="110" y="89" textAnchor="middle" fill="#fafaff" fontSize="14" fontWeight="800" letterSpacing="2">ALL STARS</text>
    </g>
  );
  return (
    <g>
      <path fill="#193c86" d="M91 15Q110 22 129 15L156 25 184 58 157 77 151 69V123Q110 128 69 123V69L63 77 36 58 64 25Z" />
      <path fill="#3974da" d="M91 15 64 25 36 58 63 77 69 69 69 41ZM129 15 156 25 184 58 157 77 151 69 151 41ZM69 82 151 36V58L69 104ZM69 113 151 67V89L87 125 69 123Z" />
      <path fill="#9fdaff" d="M43 50 65 65 63 70 40 54ZM177 50 155 65 157 70 180 54ZM69 76 132 47 69 82ZM151 61 79 107 151 68ZM151 98 100 125 117 125Z" />
      <path fill="#101f3a" stroke="#9fdaff" strokeWidth="2" d="M91 15Q110 22 129 15Q127 26 110 32Q93 26 91 15Z" />
      <path d="M69 69V42L91 15M151 69V42L129 15M69 119Q110 124 151 119" stroke="#112f62" fill="none" opacity=".55" />
      <path fill="#fff" d="M128 37H140V43Q140 47 134 50Q128 47 128 43Z" />
      <path fillRule="evenodd" fill="#fff" stroke="#192e57" strokeWidth="3" paintOrder="stroke"
        d="M89 60 93 56H105L109 60V84L105 88H93L89 84ZM96 62V82H102V62ZM112 56H132V62L122 88H114L124 62H112Z" />
    </g>
  );
}

function CropExample({ type, example, avoid }) {
  const [title, description, [x, y, width, height]] = example;
  const Mark = avoid ? X : Check;
  return (
    <figure className={styles.example}>
      <svg className={styles.diagram} viewBox="0 0 220 140" aria-hidden="true">
        <Sample type={type} />
        <path fill="#090a0c" opacity=".68" fillRule="evenodd" d={`M0 0H220V140H0Z M${x} ${y}h${width}v${height}h-${width}Z`} />
        <g stroke={avoid ? "#f6afa8" : "#fff"} fill="none">
          <rect x={x} y={y} width={width} height={height} strokeWidth="1.3" strokeDasharray="4 3" />
          <path strokeWidth="3" strokeLinecap="round"
            d={`M${x} ${y + 9}v-9h9 M${x + width - 9} ${y}h9v9 M${x} ${y + height - 9}v9h9 M${x + width - 9} ${y + height}h9v-9`} />
        </g>
      </svg>
      <figcaption>
        <strong><Mark className={avoid ? styles.avoid : styles.keep} size={16} strokeWidth={3} aria-hidden="true" />{title}</strong>
        <p>{description}</p>
      </figcaption>
    </figure>
  );
}

export default function CropGuide({ type }) {
  const [good, bad] = guides[type] || guides.garment;
  return <>
    <CropExample type={type} example={good} />
    <CropExample type={type} example={bad} avoid />
  </>;
}

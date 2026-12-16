"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Eye, EyeOff, Layers2 } from "lucide-react";
import SectionBadge from "./SectionBadge";
import styles from "./SeparateArtShowcase.module.css";

// Each transparent layer uses the full artboard so identity transforms restore
// the original registration. The offsets describe only the separated pose.
function layer(file, label, lift, tilt, scale, thumb = "50% 50%") {
  return { file, label, lift, tilt, scale, thumb };
}

const projects = [
  {
    id: "crazy-train", name: "Sample 1", ratio: "1472 / 2636",
    layers: [
      layer("title", "Title", -14, 12, 1.03, "50% 25%"),
      layer("train", "Locomotive", -9, 16, 1.08),
      layer("smoke", "Smoke", -6, 12, 1.06, "46% 32%"),
      layer("tracks", "Railroad tracks", 6, 57, 1.13, "50% 68%"),
      layer("flames", "Flames", 26, 74, 1.07),
      layer("base", "Base artwork", 16, 74, 1),
    ],
  },
  {
    id: "solar", name: "Sample 2", ratio: "1472 / 2636",
    layers: [
      layer("lettering", "Lettering", -16, 19, .99, "50% 34%"),
      layer("sun", "Sun emblem", -4, 8, 1.07, "76% 17%"),
      layer("palms", "Palm trees", -11, 36, 1.08, "20% 70%"),
      layer("sides", "Side panels", -1, 46, 1.1, "9% 64%"),
      layer("rays", "Sun rays", 28, 60, 1.05, "70% 15%"),
      layer("sunset", "Sunset", 16, 74, 1),
    ],
  },
  {
    id: "tropa", name: "Sample 3", ratio: "1664 / 2480",
    layers: [
      layer("title", "Team name", -10, 16, 1.08),
      layer("crown", "Crown", -12, 12, 1.08, "50% 25%"),
      layer("mark", "Chest logo", -5, 14, .99, "31% 15%"),
      layer("number", "Number patch", -14, 36, 1.12, "81% 92%"),
      layer("stripes", "Side stripes", 15, 55, 1.02, "10% 44%"),
      layer("base", "Base artwork", 16, 74, 1),
    ],
  },
  {
    id: "fiesta", name: "Sample 4", ratio: "1664 / 2480",
    layers: [
      layer("crest", "Crest", -9, 8, .97, "50% 6%"),
      layer("title", "Lettering", -8, 10, 1.1, "50% 24%"),
      layer("dancers", "Dancers", -3, 28, 1.02, "52% 62%"),
      layer("base", "Background", 16, 74, 1),
    ],
  },
];

const asset = (project, file = "original") => `/samples/separate-art/${project.id}/${file}.webp`;

function ArtworkPreview({ project }) {
  const [hidden, setHidden] = useState([]);
  const toggleLayer = (file) => setHidden(current => current.includes(file)
    ? current.filter(id => id !== file) : [...current, file]);

  return (
    <div className={styles.preview} aria-label={`${project.name} layer preview`} role="group">
      <div className={styles.scene} aria-hidden="true">
        <div className={styles.artboard} style={{ aspectRatio: project.ratio }}>
          {project.layers.map(({ file, lift, tilt, scale }, index) => (
            <img
              key={file} alt="" src={asset(project, file)} draggable={false}
              className={styles.plane} data-hidden={hidden.includes(file)}
              style={{
                zIndex: project.layers.length - index,
                "--lift": `${lift}%`, "--tilt": `${tilt}deg`, "--zoom": scale,
              }}
            />
          ))}
        </div>
      </div>
      <div className={styles.inspector}>
        <strong>Reference</strong>
        <div className={styles.reference}>
          <img src={asset(project)} alt={`Original ${project.name} artwork`} />
        </div>
        <strong>Layers</strong>
        {project.layers.map(({ file, label, thumb }) => {
          const visible = !hidden.includes(file);
          const Icon = visible ? Eye : EyeOff;
          return (
            <button type="button" key={file} className={styles.layer}
              aria-pressed={visible} aria-label={`${label} layer`}
              onClick={() => toggleLayer(file)}>
              <span className={styles.swatch} style={{
                backgroundImage: `url("${asset(project, file)}")`, backgroundPosition: thumb,
              }} />
              <span>{label}</span>
              <Icon size={14} aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default function SeparateArtShowcase({ onTry }) {
  const container = useRef(null);
  const [active, setActive] = useState(projects[0]);
  const [inView, setInView] = useState(false);
  const [started, setStarted] = useState(false);

  useEffect(() => {
    // The landing page mounts after the initial session check.
    if (window.location.hash === "#separate-art") {
      document.getElementById("separate-art")?.scrollIntoView({ behavior: "instant" });
    }
    const observer = new IntersectionObserver(([entry]) => {
      setInView(entry.isIntersecting);
      if (entry.isIntersecting) setStarted(true);
    });
    observer.observe(container.current);
    return () => observer.disconnect();
  }, []);

  return (
    <section className={styles.section} id="separate-art" aria-labelledby="separate-art-heading"
      data-art-visible={inView}>
      <SectionBadge>Separate Art</SectionBadge>
      <h2 id="separate-art-heading">One artwork. <span>Every layer.</span></h2>
      <p className={styles.intro}>Turn a flat design into editable Photoshop layers.</p>
      <div className={styles.card}>
        <div className={styles.copy}>
          <span className={styles.tag}><Layers2 size={15} aria-hidden="true" /> Layered PSD</span>
          <h3>Take a design apart.</h3>
          <p>Pick a sample to see how Separate Art isolates lettering, graphics, and backgrounds. Toggle individual layers to see what you can edit.</p>
          <div className={styles.choices} role="group" aria-label="Choose a Separate Art example">
            {projects.map(project => (
              <button key={project.id} type="button" aria-pressed={project === active}
                onClick={() => setActive(project)}>
                <img src={asset(project)} loading="lazy" alt="" />
                <span>{project.name}</span>
              </button>
            ))}
          </div>
          <button type="button" className={styles.cta} onClick={onTry}>
            Try Separate Art <ArrowUpRight size={16} aria-hidden="true" />
          </button>
        </div>
        <div ref={container} className={styles.stage}>
          {started && <ArtworkPreview key={active.id} project={active} />}
        </div>
      </div>
    </section>
  );
}

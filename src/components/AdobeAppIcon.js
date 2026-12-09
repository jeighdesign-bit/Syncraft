export default function AdobeAppIcon({ app, active = true }) {
  const isPhotoshop = app === "ps";
  return (
    <span
      aria-hidden="true"
      style={{
        width: 18,
        height: 18,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        borderRadius: 3,
        border: "1px solid rgba(255,255,255,0.8)",
        background: "#050505",
        color: "#ffffff",
        fontSize: 9,
        lineHeight: 1,
        fontWeight: 700,
        letterSpacing: "-0.25px",
        opacity: active ? 1 : 0.4,
      }}
    >
      {isPhotoshop ? "Ps" : "Ai"}
    </span>
  );
}

/**
 * One seal cropped out of /badges/gigglenode-badges.png.
 *
 * The sheet is 1024px with 400px badge crops centred in each quadrant, so
 * 256% background-size plus these positions frames a single badge. Only the
 * Elite seal carries motion; the other three stay still.
 */
const BADGES = {
  verified: { label: "Verified user", position: "15.4% 15.4%" },
  "top-reviewer": { label: "Top reviewer", position: "84.6% 15.4%" },
  "ai-owner": { label: "AI owner", position: "15.4% 84.6%" },
  elite: { label: "GiggleNode Elite", position: "84.6% 84.6%" },
} as const;

export type BadgeKind = keyof typeof BADGES;

export default function BadgeSeal({
  kind,
  size = 72,
  className = "",
  animate = true,
}: {
  kind: BadgeKind;
  size?: number;
  className?: string;
  /** Only the Elite seal has motion; locked marks can opt out. */
  animate?: boolean;
}) {
  const badge = BADGES[kind];
  return (
    <span
      aria-hidden="true"
      title={badge.label}
      className={`badge-seal ${kind === "elite" && animate ? "badge-seal--elite" : ""} ${className}`.trim()}
      style={{
        width: size,
        height: size,
        backgroundSize: "256% 256%",
        backgroundPosition: badge.position,
      }}
    />
  );
}

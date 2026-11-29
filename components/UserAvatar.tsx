/**
 * Member avatar. Most accounts only have an initial in `avatar`; the site
 * account carries a logo in `avatarUrl`, so public surfaces stay consistent.
 */
export default function UserAvatar({
  user,
  size = 36,
  rounded = "rounded-full",
  className = "",
}: {
  user: { name: string; avatar: string; avatarUrl?: string | null };
  size?: number;
  rounded?: string;
  className?: string;
}) {
  return (
    <span
      className={`grid shrink-0 place-items-center overflow-hidden bg-gradient-to-br from-indigo-500 to-cyan-500 font-bold text-white ${rounded} ${className}`.trim()}
      style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.36)) }}
      title={user.name}
    >
      {user.avatarUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={user.avatarUrl}
          alt=""
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          className="h-full w-full bg-white object-contain p-[9%]"
        />
      ) : (
        user.avatar
      )}
    </span>
  );
}

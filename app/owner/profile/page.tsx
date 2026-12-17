import Link from "next/link";
import { redirect } from "next/navigation";
import { saveOwnerProfileAction } from "@/app/owner-actions";
import AiLogo from "@/components/AiLogo";
import { getCurrentOwner } from "@/lib/owner-auth";
import { aiIdsForOwner, ownerAvatarListing, verifiedOwnerFor } from "@/lib/owners";
import { refreshDb } from "@/lib/store";

export const dynamic = "force-dynamic";

const NOTICES: Record<string, string> = {
  profile: "Profile updated.",
  password: "Password changed. Other sessions were signed out.",
  avatar: "Profile picture updated.",
};

const ERRORS: Record<string, string> = {
  name: "Display name must be at least 2 characters.",
  short: "New password must be at least 8 characters.",
  match: "The two new password fields do not match.",
  current: "Your current password is incorrect.",
  image: "That picture could not be saved. Use a JPG, PNG or WebP under 400KB.",
  storage: "The picture could not be stored right now. Please try again.",
};

export default async function OwnerProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ saved?: string; error?: string }>;
}) {
  const owner = await getCurrentOwner();
  if (!owner) redirect("/owner/login");

  const { saved, error } = await searchParams;
  const db = await refreshDb();
  const aiIds = aiIdsForOwner(db, owner.id);
  const allVerified = aiIds.length > 0 && aiIds.every((id) => verifiedOwnerFor(db, id)?.id === owner.id);
  const avatarAi = ownerAvatarListing(db, owner.id);
  const ownedAis = db.ai.filter((ai) => aiIds.includes(ai.id));
  const primaryAi = ownedAis[0];

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <section className="rounded-2xl border border-indigo-200 bg-gradient-to-br from-indigo-50 via-white to-cyan-50 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <span className="chip bg-indigo-600 text-white">AI Owner profile</span>
            <h2 className="display mt-2 text-lg text-ink">Sponsor your Tools</h2>
            <p className="mt-1 max-w-md text-[11.5px] leading-relaxed text-slate-600">
              This owner profile is separate from normal member profiles. Put your tool in front of more buyers with a
              paid placement — choose 1, 3, 6 or 12 months and get up to 10% off.
            </p>
          </div>
          <Link
            href={primaryAi ? `/sponsor?ai=${primaryAi.id}#request` : "/sponsor#request"}
            className="btn btn-primary !py-2.5 text-xs"
          >
            Sponsor your Tools →
          </Link>
        </div>
        {ownedAis.length > 1 ? (
          <div className="mt-3 flex flex-wrap gap-1.5 border-t border-indigo-100 pt-3">
            {ownedAis.map((ai) => (
              <Link
                key={ai.id}
                href={`/sponsor?ai=${ai.id}#request`}
                className="chip bg-white text-brand hover:bg-indigo-50"
              >
                Sponsor {ai.name} →
              </Link>
            ))}
          </div>
        ) : null}
      </section>

      <section className="card p-5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="display text-xl text-ink">Owner profile</h2>
          <span className="chip bg-emerald-50 text-emerald-700">AI Owner account</span>
          {allVerified ? <span className="chip bg-emerald-50 text-emerald-700">✓ Verified owner</span> : null}
        </div>
        <p className="mt-1 text-[11px] leading-relaxed text-muted">
          Your username and company email are managed by the site team. You can change your picture, display name and
          password here.
        </p>
        {saved && NOTICES[saved] ? (
          <p className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
            {NOTICES[saved]}
          </p>
        ) : null}
        {error && ERRORS[error] ? (
          <p className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
            {ERRORS[error]}
          </p>
        ) : null}

        <div className="mt-4 flex items-center gap-4 border-t border-line pt-4">
          {avatarAi ? (
            <AiLogo slug={avatarAi.slug} logo={avatarAi.logo} color={avatarAi.color} size={64} rounded="rounded-2xl" />
          ) : (
            <span className="grid h-16 w-16 place-items-center rounded-2xl bg-brand-soft text-lg font-extrabold text-brand">
              {owner.initials}
            </span>
          )}
          <div className="min-w-0">
            <p className="text-sm font-semibold text-ink">Profile picture</p>
            <p className="text-[11px] leading-relaxed text-muted">
              {avatarAi
                ? `Your picture is the ${avatarAi.name} logo, taken from the listing you own.`
                : "A picture appears once a listing is linked to this login."}
            </p>
          </div>
        </div>

        <form action={saveOwnerProfileAction} className="mt-4 space-y-3 border-t border-line pt-4">
          <label className="block text-xs font-semibold text-slate-600">
            Display name
            <input name="displayName" required defaultValue={owner.displayName} maxLength={60} className="field mt-1 w-full" />
          </label>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block text-xs font-semibold text-slate-600">
              Username
              <input readOnly value={owner.username} className="field mt-1 w-full bg-slate-50 text-slate-500" />
            </label>
            <label className="block text-xs font-semibold text-slate-600">
              Company email
              <input readOnly value={owner.email} className="field mt-1 w-full bg-slate-50 text-slate-500" />
            </label>
          </div>

          <div className="rounded-xl border border-line/70 bg-slate-50/60 p-3">
            <p className="text-xs font-bold text-ink">Change password</p>
            <p className="text-[10.5px] text-muted">Leave these empty to keep the current password.</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-3">
              <label className="block text-[11px] font-semibold text-slate-600">
                Current
                <input name="currentPassword" type="password" autoComplete="current-password" className="field mt-1 w-full" />
              </label>
              <label className="block text-[11px] font-semibold text-slate-600">
                New (8+)
                <input name="newPassword" type="password" autoComplete="new-password" className="field mt-1 w-full" />
              </label>
              <label className="block text-[11px] font-semibold text-slate-600">
                Confirm
                <input name="confirmPassword" type="password" autoComplete="new-password" className="field mt-1 w-full" />
              </label>
            </div>
          </div>

          <button className="btn btn-primary">Save profile</button>
        </form>
      </section>

      <section className="card p-5 text-[11px] leading-relaxed text-muted">
        <p className="text-xs font-bold text-ink">Account</p>
        <p className="mt-1">
          Verified on {owner.verifiedAt ? new Date(owner.verifiedAt).toLocaleDateString("en-IN") : "—"} from{" "}
          {owner.verifiedFrom ?? "—"} · last sign in{" "}
          {owner.lastLoginAt ? new Date(owner.lastLoginAt).toLocaleString("en-IN") : "never"}.
        </p>
        <p className="mt-1">
          Editing mode: {owner.tier === "live" ? "changes go live immediately" : "changes wait for admin approval"}. The
          site team can switch this at any time.
        </p>
      </section>
    </div>
  );
}

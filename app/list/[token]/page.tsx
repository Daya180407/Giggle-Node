import Link from "next/link";
import type { Metadata } from "next";
import AiCard from "@/components/AiCard";
import { buildView } from "@/lib/rank";
import { readDb } from "@/lib/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Shared AI List",
  robots: { index: false, follow: false },
};

export default async function SharedListPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const db = await readDb();
  const owner = db.users.find((user) => Boolean(user.listShareToken) && user.listShareToken === token && !user.banned);

  if (!owner) {
    return (
      <div className="mx-auto max-w-md px-4 py-16 text-center sm:py-20">
        <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-slate-100 text-2xl">🔒</div>
        <h1 className="display mt-4 text-2xl text-ink">This list is private</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          The owner turned off sharing, or the link is no longer valid.
        </p>
        <Link href="/my-list" className="btn btn-primary mt-5">
          Open my list
        </Link>
      </div>
    );
  }

  const view = buildView(db);
  const stats = db.bookmarks
    .filter((bookmark) => bookmark.userId === owner.id)
    .map((bookmark) => view.aiStats.get(bookmark.aiId))
    .filter((stat): stat is NonNullable<typeof stat> => Boolean(stat && !stat.ai.hidden));

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <span className="eyebrow">Shared shortlist</span>
      <h1 className="display mt-1.5 text-3xl text-ink sm:text-4xl">{owner.name}&apos;s AI list</h1>
      <p className="mt-1.5 text-sm text-muted">
        {stats.length} saved {stats.length === 1 ? "tool" : "tools"} · shared from GiggleNode
      </p>

      {stats.length ? (
        <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {stats.map((stat) => (
            <AiCard key={stat.ai.id} stat={stat} saved={false} back={`/list/${token}`} />
          ))}
        </div>
      ) : (
        <div className="card mt-6 p-10 text-center">
          <p className="text-sm text-muted">This list is empty right now.</p>
          <Link href="/category/all" className="btn btn-primary mt-4">
            Browse AI tools
          </Link>
        </div>
      )}
    </div>
  );
}

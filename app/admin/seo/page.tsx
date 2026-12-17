import Link from "next/link";
import { saveSeoAction } from "@/app/actions";
import { AdminSetting, AdminToggle } from "@/components/admin/SettingHelp";
import { requireAreaPage } from "@/lib/permissions";
import { cleanSiteUrl } from "@/lib/seo";
import { analyticsIds } from "@/lib/seo-tags";
import { getSiteSettings } from "@/lib/settings";
import { readDb } from "@/lib/store";

export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  siteurl: "Website address must look like https://gigglenode.com (https and no path at the end).",
  gtm: "Google Tag Manager ID must look like GTM-ABC1234.",
  ga4: "Google Analytics ID must look like G-ABC123XYZ (or an old UA-123456-1 id).",
  pixel: "Meta Pixel ID is the long number from Meta Events Manager (digits only).",
  clarity: "Clarity project ID is the short code from your Clarity dashboard.",
  image: "Share image must be a site path like /og.png or a full https:// link.",
  twitter: "X / Twitter handle can only contain letters, numbers and underscores (max 15).",
};

export default async function AdminSeoPage({
  searchParams,
}: {
  searchParams: Promise<{ saved?: string; error?: string }>;
}) {
  await requireAreaPage("settings");
  const { saved, error } = await searchParams;
  const settings = getSiteSettings(readDb());
  const seo = settings.seo;
  const ids = analyticsIds(seo);
  const site = cleanSiteUrl(seo.siteUrl);

  const chips = [
    { label: "Indexing", on: seo.indexable, text: seo.indexable ? "Crawlers allowed" : "No-index mode" },
    { label: "Search Console", on: Boolean(seo.googleVerification), text: seo.googleVerification ? "Verified tag saved" : "Not verified" },
    { label: "Bing Webmaster", on: Boolean(seo.bingVerification), text: seo.bingVerification ? "Verified tag saved" : "Not verified" },
    { label: "Tag Manager", on: Boolean(ids.gtm), text: ids.gtm || "Not set" },
    { label: "Analytics", on: Boolean(ids.gtm || ids.ga4), text: ids.ga4 ? ids.ga4 : ids.gtm ? "GA4 through GTM" : "Not set" },
    { label: "Meta Pixel", on: Boolean(ids.pixel), text: ids.pixel ? "Pixel saved" : "Not set" },
    { label: "Clarity", on: Boolean(ids.clarity), text: ids.clarity ? "Project saved" : "Not set" },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">Growth</p>
          <h2 className="display mt-1 text-2xl text-ink">SEO &amp; analytics</h2>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted">
            Website address, search-engine verification and every tracking tag. Anything you paste here goes live on
            the next page load — no code change, no redeploy.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <Link href="/sitemap.xml" target="_blank" className="btn btn-ghost !py-1.5 text-[11px]">
            Sitemap ↗
          </Link>
          <Link href="/robots.txt" target="_blank" className="btn btn-ghost !py-1.5 text-[11px]">
            robots.txt ↗
          </Link>
        </div>
      </div>

      {saved ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-800">
          SEO and analytics settings saved. Open the site in a private window to see the new tags in the page source.
        </div>
      ) : null}
      {error ? (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-medium text-rose-700">
          {ERRORS[error] ?? "That value could not be saved. Check it and try again."}
        </div>
      ) : null}

      <section className="card p-3">
        <div className="flex flex-wrap gap-1.5">
          {chips.map((chip) => (
            <span
              key={chip.label}
              className={`chip ${chip.on ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"}`}
            >
              {chip.label}: {chip.text}
            </span>
          ))}
        </div>
        <p className="mt-2 text-[11px] leading-relaxed text-muted">
          Current address: <span className="font-semibold text-ink">{site}</span>. Canonical links, the sitemap, the RSS
          feed and social share previews all use this address.
        </p>
      </section>

      <form action={saveSeoAction} className="space-y-4">
        <section className="card p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold">Website address &amp; search preview</h3>
              <p className="text-xs text-muted">The base every page uses for canonical links and share cards.</p>
            </div>
            <span className="chip bg-slate-100 text-slate-500">Required</span>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <AdminSetting
              id="siteUrl"
              label="Website address (with https)"
              help={{
                what: "The main domain of the site. Every canonical URL, the sitemap and share links are built from it.",
                setup: "Paste the live domain exactly as visitors type it, for example https://gigglenode.com. No slash at the end.",
                when: "Only when the site moves to a new domain. Change it here once and the whole site follows.",
              }}
            >
              <input id="siteUrl" name="siteUrl" defaultValue={seo.siteUrl} className="field" placeholder="https://gigglenode.com" />
            </AdminSetting>
            <AdminSetting
              id="twitterHandle"
              label="X / Twitter handle"
              help={{
                what: "Credited when someone shares a page on X, and used inside the site's structured data.",
                setup: "Type the handle with or without @, for example @gigglenode. Leave it empty if you have no account.",
                when: "When the brand account changes.",
              }}
            >
              <input id="twitterHandle" name="twitterHandle" defaultValue={seo.twitterHandle} className="field" placeholder="@gigglenode" />
            </AdminSetting>
            <div className="sm:col-span-2">
              <AdminSetting
                id="defaultTitle"
                label="Homepage title (browser tab & Google result)"
                help={{
                  what: "The blue line Google shows for the homepage. Other pages keep their own titles.",
                  setup: "Keep it under 60 characters and put the main keyword first, for example: Best AI Tools 2026, Rated by Real Users.",
                  when: "When the main offer or keyword changes. A clear title brings more clicks than a clever one.",
                }}
              >
                <input id="defaultTitle" name="defaultTitle" defaultValue={seo.defaultTitle} className="field" maxLength={120} />
              </AdminSetting>
            </div>
            <div className="sm:col-span-2">
              <AdminSetting
                id="defaultDescription"
                label="Homepage description (the grey line under the title)"
                help={{
                  what: "The two-line summary Google usually shows under the homepage title.",
                  setup: "Write one clear sentence of 140–160 characters: what the site offers and why it is trustworthy.",
                  when: "When the homepage message changes. A good description lifts the click-through rate.",
                }}
              >
                <textarea
                  id="defaultDescription"
                  name="defaultDescription"
                  rows={3}
                  defaultValue={seo.defaultDescription}
                  className="field"
                  maxLength={320}
                />
              </AdminSetting>
            </div>
            <div className="sm:col-span-2">
              <AdminSetting
                id="keywords"
                label="Main keywords (comma separated)"
                help={{
                  what: "A short list of the phrases the site wants to rank for. Search engines treat it as a hint.",
                  setup: "Separate phrases with commas, for example: best AI tools, AI comparison, free AI apps. 8–12 phrases is plenty.",
                  when: "When a new category or use case becomes important.",
                }}
              >
                <input id="keywords" name="keywords" defaultValue={seo.keywords.join(", ")} className="field" />
              </AdminSetting>
            </div>
            <div className="sm:col-span-2">
              <AdminSetting
                id="ogImage"
                label="Social share image"
                help={{
                  what: "The picture shown when a page is shared on WhatsApp, X, LinkedIn or Facebook.",
                  setup: "Use a 1200 × 630 image. Upload it in Media Library, then paste its path here (for example /og.png) or a full https link.",
                  when: "For a rebrand, a big launch or a seasonal campaign.",
                }}
              >
                <input id="ogImage" name="ogImage" defaultValue={seo.ogImage} className="field" placeholder="/og.png" />
              </AdminSetting>
            </div>
          </div>

          <div className="mt-3 rounded-xl border border-line bg-slate-50/70 p-3">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Google result preview</p>
            <p className="mt-1 truncate text-[13px] font-medium text-[#1a0dab]">{seo.defaultTitle}</p>
            <p className="truncate text-[11px] text-emerald-700">{site.replace(/^https?:\/\//, "")}</p>
            <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-relaxed text-slate-600">{seo.defaultDescription}</p>
          </div>

          <div className="mt-3">
            <AdminToggle
              name="indexable"
              label="Let search engines index the site"
              detail="Off adds noindex to every page and blocks crawlers in robots.txt."
              defaultChecked={seo.indexable}
              help={{
                what: "The master switch for Google and Bing. Off hides the whole site from search results.",
                setup: "Keep it on for the live site.",
                when: "Turn it off only for a private staging copy or a short maintenance window. Never leave it off for the real site.",
              }}
            />
          </div>
        </section>

        <section className="card p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold">Google: Search Console, Tag Manager and Analytics</h3>
              <p className="text-xs text-muted">The three things every site needs to be found and measured.</p>
            </div>
            <span className="chip bg-slate-100 text-slate-500">Google</span>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <AdminSetting
              id="googleVerification"
              label="Search Console verification code"
              help={{
                what: "Proves to Google that you own this website, so Search Console can report rankings, clicks and errors.",
                setup: "In Search Console choose URL prefix, pick the HTML tag method, and copy only the content value — the part inside content=\"…\".",
                when: "Once per domain. If verification fails, re-copy the current tag from Search Console.",
              }}
            >
              <input
                id="googleVerification"
                name="googleVerification"
                defaultValue={seo.googleVerification}
                className="field font-mono text-[11px]"
                placeholder="abc123…"
              />
            </AdminSetting>
            <AdminSetting
              id="bingVerification"
              label="Bing Webmaster verification code"
              help={{
                what: "The same ownership proof for Bing, which also powers some AI search answers.",
                setup: "In Bing Webmaster Tools choose the meta tag method and copy the content value of msvalidate.01.",
                when: "Once per domain, or when Bing asks to re-verify.",
              }}
            >
              <input
                id="bingVerification"
                name="bingVerification"
                defaultValue={seo.bingVerification}
                className="field font-mono text-[11px]"
                placeholder="1234ABCD…"
              />
            </AdminSetting>
            <AdminSetting
              id="gtmId"
              label="Google Tag Manager container ID"
              help={{
                what: "Loads one container that can hold Analytics, Ads conversion tags and any other tool — change tags later without touching the site.",
                setup: "In Tag Manager open your container and copy the ID from the top bar (GTM-XXXXXXX). Paste it here.",
                when: "When you create a new container. If Tag Manager is set, the Analytics field below is ignored to avoid counting every visit twice.",
              }}
            >
              <input id="gtmId" name="gtmId" defaultValue={seo.gtmId} className="field font-mono text-[11px]" placeholder="GTM-ABC1234" />
            </AdminSetting>
            <AdminSetting
              id="ga4Id"
              label="Google Analytics measurement ID (no Tag Manager)"
              help={{
                what: "Sends page views and events to Google Analytics 4 directly.",
                setup: "In Analytics open Admin → Data streams → your web stream and copy the ID that starts with G-.",
                when: "Only when you are not using Tag Manager. With Tag Manager, add the GA4 tag inside Tag Manager instead and leave this empty.",
              }}
            >
              <input id="ga4Id" name="ga4Id" defaultValue={seo.ga4Id} className="field font-mono text-[11px]" placeholder="G-ABC123XYZ" />
            </AdminSetting>
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-muted">
            Tag Manager is the flexible option: install it once, then any new tool (Ads, Hotjar, LinkedIn, Pinterest) can
            be added from the Tag Manager dashboard without editing the site. Analytics-only sites can skip Tag Manager
            and use the G- ID field.
          </p>
        </section>

        <section className="card p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold">Other useful tools</h3>
              <p className="text-xs text-muted">Optional. Each one loads only when its ID is filled in.</p>
            </div>
            <span className="chip bg-slate-100 text-slate-500">Optional</span>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <AdminSetting
              id="clarityId"
              label="Microsoft Clarity project ID"
              help={{
                what: "Free heatmaps and session recordings that show where visitors scroll, click and get stuck.",
                setup: "Create a project at clarity.microsoft.com, open Settings → Setup and copy the project ID.",
                when: "When you want to understand why a page is not converting. Keep it on for a few weeks, then review the recordings.",
              }}
            >
              <input id="clarityId" name="clarityId" defaultValue={seo.clarityId} className="field font-mono text-[11px]" placeholder="abcd1234" />
            </AdminSetting>
            <AdminSetting
              id="metaPixelId"
              label="Meta Pixel ID (Facebook & Instagram)"
              help={{
                what: "Measures visits from Facebook and Instagram ads and builds retargeting audiences.",
                setup: "In Meta Events Manager open your pixel → Settings and copy the pixel ID (a long number).",
                when: "Only if you plan to run Meta ads. It is not needed for normal search traffic.",
              }}
            >
              <input id="metaPixelId" name="metaPixelId" defaultValue={seo.metaPixelId} className="field font-mono text-[11px]" placeholder="123456789012345" />
            </AdminSetting>
          </div>
        </section>

        <section className="card border-sky-200 bg-sky-50/50 p-4">
          <h3 className="text-sm font-bold text-sky-900">Simple setup order (recommended)</h3>
          <ol className="mt-2 space-y-1.5 text-[11.5px] leading-relaxed text-sky-900/90">
            <li>
              <strong>1. Search Console</strong> — verify the domain, then submit <code>https://gigglenode.com/sitemap.xml</code>.
              This is what actually gets pages into Google.
            </li>
            <li>
              <strong>2. Tag Manager</strong> — paste the GTM container ID. Inside Tag Manager add a GA4 configuration tag
              and a GA4 event tag with the trigger “Custom Event = page_view” so route changes are counted.
            </li>
            <li>
              <strong>3. Analytics</strong> — if you skip Tag Manager, paste the G- measurement ID here instead.
            </li>
            <li>
              <strong>4. Clarity</strong> — useful once real traffic arrives; it shows why people leave.
            </li>
            <li>
              <strong>5. Meta Pixel</strong> — only when you start paid social ads.
            </li>
          </ol>
          <p className="mt-2 text-[11px] leading-relaxed text-sky-900/70">
            After saving, open the site in a private window → right-click → View page source and search for your ID.
            If it is there, the tag is live. Staff pages (admin and owner dashboards) are never sent to analytics.
          </p>
        </section>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-[11px] text-muted">
            {settings.updatedAt
              ? `Last updated ${new Date(settings.updatedAt).toLocaleString("en-IN")} by ${settings.updatedBy ?? "admin"}.`
              : "No settings changes saved yet."}
          </p>
          <button className="btn btn-primary">Save SEO &amp; tags</button>
        </div>
      </form>

      <section className="card p-4">
        <h3 className="text-sm font-bold">What is already optimised for every page</h3>
        <ul className="mt-2 grid gap-1.5 text-[11.5px] leading-relaxed text-slate-600 sm:grid-cols-2">
          <li>• Unique title, description and canonical URL on every public page.</li>
          <li>• Open Graph and Twitter card tags for clean WhatsApp / X / LinkedIn previews.</li>
          <li>• Structured data: Organization, WebSite search box, AI Product + rating, Article, breadcrumbs, ranked list.</li>
          <li>• Dynamic sitemap with AI pages, models, categories, posts, community rooms and use-case rankings.</li>
          <li>• robots.txt that blocks private pages and follows the indexing switch above.</li>
          <li>• RSS feed at /feed.xml for readers and aggregators.</li>
          <li>• Mobile-first layout, fast pages and clean heading order (H1 → H2 → H3).</li>
          <li>• No index for login, checkout, profile, owner and admin screens.</li>
        </ul>
      </section>
    </div>
  );
}

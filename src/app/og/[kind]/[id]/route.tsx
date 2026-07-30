import { ImageResponse } from "next/og";
import { resolveOgCard, type OgCard } from "@/lib/community/og";
import { isOgKind } from "@/lib/community/urls";

/**
 * The OG link-preview card for one public surface (architecture §8, retention
 * wireframe §5). ONE route for all five kinds rather than five
 * `opengraph-image.tsx` files: the image lightbox is a VIEW of `/c/[id]`
 * (`?img=`), and the file convention cannot vary a card by search param — so a
 * hand-built route was needed anyway, and five copies of the template would be
 * five places for the blur rule to rot.
 *
 * PUBLIC alongside its page (§8): an OG scraper carries no cookie. It leaks
 * nothing a logged-out visitor cannot already read on the page itself, and
 * removed/archived subjects resolve to null → 404, so the site-default card
 * unfurls for a tombstone instead of a preview of what was taken down.
 *
 * The blurred-explicit variant (decision 16) is decided from stored
 * classification inside `resolveOgCard`, never from the request.
 */

// Module-local, NOT exported: this is a Route Handler, and Next's generated
// route types reject any export outside the handler contract (GET/runtime/…).
// The `size`/`contentType` export convention belongs to `opengraph-image.tsx`,
// not to `route.tsx` — here the dimensions are just constants ImageResponse is
// handed explicitly at the bottom of this file.
const size = { width: 1200, height: 630 };

/**
 * The tokens, spelled out. This file renders through satori, which resolves no
 * CSS custom properties and inherits no stylesheet — so `globals.css` cannot
 * reach here and every colour is the token's own value, copied with its name.
 * `--ad-from`/`--ad-to` are the After Dark gradient; the per-theme retints do
 * not apply, a card has no viewer theme.
 */
const BG = "hsl(222, 24%, 7%)"; // --background
const PANEL = "hsl(222, 20%, 12%)"; // between --card and --secondary
const BORDER = "hsl(222, 18%, 22%)"; // --border, lifted for a 1200px canvas
const FG = "hsl(220, 14%, 92%)"; // --foreground
const MUTED = "rgba(220, 226, 240, 0.62)"; // --muted-foreground
const BRAND = "hsl(217, 91%, 60%)"; // --primary
const AD_FROM = "hsl(350, 85%, 62%)"; // --ad-from
const AD_TO = "hsl(300, 80%, 62%)"; // --ad-to

/** Art panel width for the portrait layouts (§5a–5c draw 150 of 380); the image
 *  layout, where the art IS the subject, takes half the card. */
const ART = 474;
const ART_FULL = 600;

/**
 * The brand line every card opens with (§5a): the blue app mark plus the kind
 * in tracked caps — "CHAR", "CHAR · CHAT". The kind rides the wordmark rather
 * than a second eyebrow line, which is what the design's density buys.
 */
function Wordmark({ label }: { label: string }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: 50,
          height: 50,
          borderRadius: 16,
          background: BRAND,
          color: "#fff",
          fontSize: 30,
          fontWeight: 700,
        }}
      >
        C
      </div>
      <div style={{ fontSize: 34, fontWeight: 700, letterSpacing: "0.08em", color: FG }}>
        {label}
      </div>
    </div>
  );
}

/** The neutral bordered stat pill (§5a's `.chip`). */
function StatChip({ children }: { children: string }) {
  return (
    <div
      style={{
        display: "flex",
        alignSelf: "flex-start",
        padding: "14px 34px",
        borderRadius: 999,
        border: `2px solid ${BORDER}`,
        background: PANEL,
        fontSize: 34,
        color: FG,
      }}
    >
      {children}
    </div>
  );
}

/** The After Dark 18+ pill — the ONE place the gradient appears on a card. */
function AdultChip({ children }: { children: string }) {
  return (
    <div
      style={{
        display: "flex",
        padding: "14px 34px",
        borderRadius: 999,
        background: `linear-gradient(to right, ${AD_FROM}, ${AD_TO})`,
        fontSize: 34,
        fontWeight: 600,
        color: "#fff",
      }}
    >
      {children}
    </div>
  );
}

/**
 * The blurred variant (§5a–5c, right frame): the real art, full-bleed, blurred
 * past any legible detail and scaled up so the crop keeps no edge sharp — an
 * enticing silhouette, per the design — under a flat dark scrim with a CENTRED
 * wordmark / title / subtitle and the After Dark 18+ pill. Same card, one flag.
 */
function BlurredCard({ card }: { card: OgCard }) {
  return (
    <div style={{ display: "flex", width: "100%", height: "100%", position: "relative", background: BG }}>
      {card.art ? (
        // Satori renders to a PNG server-side; next/image cannot exist here.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={card.art}
          width={size.width * 1.4}
          height={size.height * 1.4}
          alt=""
          style={{
            position: "absolute",
            top: -size.height * 0.2,
            left: -size.width * 0.2,
            objectFit: "cover",
            filter: "blur(50px) saturate(1.15)",
          }}
        />
      ) : null}
      <div
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: "100%",
          height: "100%",
          background: "rgba(13, 16, 26, 0.55)",
        }}
      />
      <div
        style={{
          position: "relative",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 16,
          padding: 64,
          width: "100%",
          height: "100%",
        }}
      >
        <Wordmark label={card.eyebrow} />
        <div
          style={{
            display: "flex",
            marginTop: 20,
            fontSize: 62,
            fontWeight: 700,
            letterSpacing: "-0.03em",
            color: "#fff",
            textAlign: "center",
          }}
        >
          {card.title}
        </div>
        {card.subtitle ? (
          <div style={{ display: "flex", fontSize: 32, color: "rgba(255,255,255,0.8)" }}>
            {card.subtitle}
          </div>
        ) : null}
        <div style={{ display: "flex", marginTop: 26 }}>
          <AdultChip>18+ · View on Char</AdultChip>
        </div>
      </div>
    </div>
  );
}

/**
 * The profile card (§5d): horizontal — round avatar, then wordmark, handle and
 * a two-part stat. Explicit blurs ONLY the avatar; the handle and the counts
 * stay legible, because nothing about them is the thing being withheld.
 */
function ProfileCard({ card }: { card: OgCard }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 57,
        padding: 63,
        width: "100%",
        height: "100%",
        background: BG,
        color: FG,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: 303,
          height: 303,
          flexShrink: 0,
          borderRadius: 999,
          border: `6px solid ${BORDER}`,
          background: PANEL,
          overflow: "hidden",
        }}
      >
        {card.art ? (
          // The circle mask lives on the IMG, not on a clipping parent: satori
          // does not clip a child by an ancestor's border-radius, which left the
          // avatar's square corners showing (caught in this step's browser pass).
          // eslint-disable-next-line @next/next/no-img-element -- see BlurredCard.
          <img
            src={card.art}
            width={303}
            height={303}
            alt=""
            style={{
              objectFit: "cover",
              borderRadius: 999,
              ...(card.explicit ? { filter: "blur(28px)" } : {}),
            }}
          />
        ) : (
          <div style={{ display: "flex", fontSize: 120, fontWeight: 700, color: "rgba(255,255,255,0.14)" }}>
            C
          </div>
        )}
      </div>
      <div style={{ display: "flex", flexDirection: "column", flex: 1, gap: 16 }}>
        <Wordmark label={card.eyebrow} />
        <div
          style={{
            display: "flex",
            marginTop: 14,
            fontSize: 63,
            fontWeight: 700,
            letterSpacing: "-0.03em",
          }}
        >
          {card.title}
        </div>
        {card.subtitle ? (
          <div style={{ display: "flex", fontSize: 32, color: MUTED }}>
            {card.explicit ? `${card.subtitle} · 18+` : card.subtitle}
          </div>
        ) : null}
        <div style={{ display: "flex", marginTop: 10 }}>
          {card.explicit ? (
            <AdultChip>View on Char</AdultChip>
          ) : card.stat ? (
            <StatChip>{card.stat}</StatChip>
          ) : (
            <StatChip>View on Char</StatChip>
          )}
        </div>
      </div>
    </div>
  );
}

/** The safe variant (§5a): art panel left, wordmark + title + attribution above
 *  one bordered stat chip on the right. */
function SafeCard({ card }: { card: OgCard }) {
  const artWidth = card.full ? ART_FULL : ART;
  return (
    <div style={{ display: "flex", width: "100%", height: "100%", background: BG, color: FG }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: artWidth,
          height: "100%",
          background: PANEL,
          overflow: "hidden",
        }}
      >
        {card.art ? (
          // eslint-disable-next-line @next/next/no-img-element -- see BlurredCard.
          <img src={card.art} width={artWidth} height={size.height} alt="" style={{ objectFit: "cover" }} />
        ) : (
          <div style={{ display: "flex", fontSize: 120, fontWeight: 700, color: "rgba(255,255,255,0.14)" }}>
            C
          </div>
        )}
      </div>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          flex: 1,
          padding: 50,
        }}
      >
        <Wordmark label={card.eyebrow} />
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <div style={{ fontSize: 60, fontWeight: 700, letterSpacing: "-0.03em", color: FG }}>
            {card.title}
          </div>
          {card.subtitle ? <div style={{ fontSize: 32, color: MUTED }}>{card.subtitle}</div> : null}
        </div>
        {card.stat ? <StatChip>{card.stat}</StatChip> : <StatChip>View on Char</StatChip>}
      </div>
    </div>
  );
}

export async function GET(_req: Request, props: { params: Promise<{ kind: string; id: string }> }) {
  const params = await props.params;
  if (!isOgKind(params.kind)) return new Response("not found", { status: 404 });
  let id: string;
  try {
    id = decodeURIComponent(params.id);
  } catch {
    return new Response("not found", { status: 404 }); // crawler garbage, not a 500
  }
  const card = await resolveOgCard(params.kind, id);
  if (!card) return new Response("not found", { status: 404 });

  // §5d's profile layout is its own template in BOTH states — the blur there
  // covers the avatar only, so it cannot go through the full-bleed variant.
  const body = card.round ? (
    <ProfileCard card={card} />
  ) : card.explicit ? (
    <BlurredCard card={card} />
  ) : (
    <SafeCard card={card} />
  );

  return new ImageResponse(body, {
    ...size,
    headers: {
      // Scrapers re-fetch aggressively and the card only changes when the
      // subject does. A removal drops to 404 within the hour, which is the same
      // backstop /api/public-avatar takes.
      "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
    },
  });
}

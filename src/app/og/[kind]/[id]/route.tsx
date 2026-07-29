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

export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const BG = "hsl(222, 24%, 7%)";
const PANEL = "hsl(222, 20%, 12%)";
const FG = "hsl(220, 14%, 92%)";
const MUTED = "rgba(220, 226, 240, 0.62)";
const BRAND = "hsl(217, 91%, 60%)";

/** Art panel width for the portrait layouts; the image layout takes half. */
const ART = 300;

function Wordmark({ style }: { style?: React.CSSProperties }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 12, ...style }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: 40,
          height: 40,
          borderRadius: 10,
          background: BRAND,
          color: "#fff",
          fontSize: 26,
          fontWeight: 700,
        }}
      >
        C
      </div>
      <div style={{ fontSize: 28, fontWeight: 700, letterSpacing: "-0.02em", color: FG }}>Char</div>
    </div>
  );
}

/**
 * The blurred variant: the real art, full-bleed, blurred past any legible detail
 * and scaled up so the crop keeps no edge sharp — an enticing silhouette, per
 * the wireframe — under a dark scrim with the wordmark, the title and an
 * 18+ / View-on-Char overlay. Same card, one flag.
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
            filter: "blur(64px) saturate(1.15)",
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
          background: "linear-gradient(120deg, rgba(8,10,18,0.82), rgba(8,10,18,0.55))",
        }}
      />
      <div
        style={{
          position: "relative",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: 64,
          width: "100%",
          height: "100%",
        }}
      >
        <Wordmark />
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ fontSize: 20, letterSpacing: "0.14em", color: MUTED }}>{card.eyebrow}</div>
          <div style={{ fontSize: 68, fontWeight: 700, letterSpacing: "-0.03em", color: "#fff" }}>
            {card.title}
          </div>
          {card.subtitle ? (
            <div style={{ fontSize: 28, color: MUTED }}>{card.subtitle}</div>
          ) : null}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <div
            style={{
              display: "flex",
              padding: "8px 18px",
              borderRadius: 999,
              border: "2px solid rgba(255,255,255,0.5)",
              fontSize: 26,
              fontWeight: 700,
              color: "#fff",
            }}
          >
            18+
          </div>
          <div style={{ fontSize: 26, color: "rgba(255,255,255,0.8)" }}>View on Char</div>
        </div>
      </div>
    </div>
  );
}

/** The safe variant: art panel left, title + attribution + one stat right. */
function SafeCard({ card }: { card: OgCard }) {
  const artWidth = card.full ? 520 : ART;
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
          <img
            src={card.art}
            width={card.round ? 260 : artWidth}
            height={card.round ? 260 : size.height}
            alt=""
            style={{ objectFit: "cover", borderRadius: card.round ? 999 : 0 }}
          />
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
          padding: 64,
        }}
      >
        <Wordmark />
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div style={{ fontSize: 20, letterSpacing: "0.14em", color: MUTED }}>{card.eyebrow}</div>
          <div style={{ fontSize: 60, fontWeight: 700, letterSpacing: "-0.03em", color: FG }}>
            {card.title}
          </div>
          {card.subtitle ? <div style={{ fontSize: 28, color: MUTED }}>{card.subtitle}</div> : null}
        </div>
        {card.stat ? (
          <div style={{ display: "flex", fontSize: 30, fontWeight: 600, color: BRAND }}>{card.stat}</div>
        ) : (
          <div style={{ display: "flex", fontSize: 26, color: MUTED }}>View on Char</div>
        )}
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

  return new ImageResponse(card.explicit ? <BlurredCard card={card} /> : <SafeCard card={card} />, {
    ...size,
    headers: {
      // Scrapers re-fetch aggressively and the card only changes when the
      // subject does. A removal drops to 404 within the hour, which is the same
      // backstop /api/public-avatar takes.
      "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
    },
  });
}

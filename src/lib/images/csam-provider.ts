// The CSAM hash-match provider behind the upload screen (csam-screen.ts).
// ONE contract, ONE real adapter (Microsoft PhotoDNA Cloud Service) and ONE
// fake — selected by `CHAR_CSAM_PROVIDER`, read per call like every other
// moderation setting (an operator flip takes effect on the next request).
//
// Contract: bytes in → `{ verdict: "clear" | "match" }` out, or a TYPED
// failure (`CsamProviderError`) whose `kind` is the fail-closed split the
// screen depends on (CLAUDE.md §10 / audit F1):
//   infra     — the provider is down, slow or rate-limiting us (timeout, 429,
//               5xx, network). The upload is refused with "try again later".
//   misconfig — OUR side is wrong (rejected credential, 4xx, an unparseable
//               body, an unknown provider, the fake under a production build).
//               Also refused, AND reported — never read as "allowed".
//
// PhotoDNA wire shape. Microsoft publishes the reference only inside the
// subscriber portal (https://developer.microsoftmoderator.com/apis — "after
// onboarding, subscribers get access to the API Management Portal"), so this
// adapter is built against the public, in-production client Wikimedia runs:
//   https://github.com/wikimedia/mediawiki-extensions-MediaModeration
//     extension.json ........ MediaModerationPhotoDNAUrl =
//                             https://api.microsoftmoderator.com/photodna/v1.0/Match
//     src/Services/MediaModerationPhotoDNAServiceProvider.php
//                             POST, body = the raw image bytes,
//                             headers Content-Type: <image mime> and
//                             Ocp-Apim-Subscription-Key: <key>
//     src/PhotoDNA/Response.php
//                             JSON { Status: { Code, Description }, IsMatch,
//                             MatchDetails, TrackingId }; Status.Code 3000 = OK,
//                             3002 bad params, 3004 unknown, 3206 not an image,
//                             3208 pixel size out of range (min 160×160, max
//                             4 MB), 3209 request size exceeded
//   https://phabricator.wikimedia.org/T287511 (a verbatim error response)
//   https://www.microsoft.com/en-us/PhotoDNA/Documentation (the portal pointer)
// The owner's live credential is the acceptance test for this mapping: the
// preflight (scripts/photodna-preflight.mjs) posts a synthetic image and
// expects Status.Code 3000 + IsMatch=false. Until that has run, this adapter
// is built from the above and NOT live-fired (see operator-backlog.md).

import sharp from "@/lib/images/sharp";
import { z } from "zod";

export type CsamVerdict =
  | { verdict: "clear" }
  | { verdict: "match"; providerRef: string | null };

export type CsamFailureKind = "infra" | "misconfig";

export class CsamProviderError extends Error {
  readonly kind: CsamFailureKind;
  constructor(kind: CsamFailureKind, message: string) {
    super(message);
    this.name = "CsamProviderError";
    this.kind = kind;
  }
}

export interface CsamProvider {
  readonly name: CsamProviderName;
  match(bytes: Uint8Array, signal: AbortSignal): Promise<CsamVerdict>;
}

/** Wall-clock bound on one provider call — the screen sits inline in an
 *  upload request, so a hung vendor must become a 503, not a hung route. */
export const CSAM_PROVIDER_TIMEOUT_MS = 15_000;

export const CSAM_PROVIDER_NAMES = ["photodna", "fake"] as const;
export type CsamProviderName = (typeof CSAM_PROVIDER_NAMES)[number];

export const PHOTODNA_DEFAULT_MATCH_URL = "https://api.microsoftmoderator.com/photodna/v1.0/Match";

type ProviderConfig =
  | { name: "fake" }
  | { name: "photodna"; key: string; url: string };

// Every read is a LITERAL `process.env.X` (env-contract.test.ts discovers
// configuration by scanning for that form).
function readConfig(): ProviderConfig {
  const name = (process.env.CHAR_CSAM_PROVIDER ?? "").trim().toLowerCase();
  if (name === "") {
    throw new CsamProviderError(
      "misconfig",
      "CHAR_CSAM_PROVIDER is REQUIRED while CHAR_CSAM_SCREEN=on — set photodna (or fake on a dev laptop)",
    );
  }
  if (name === "fake") {
    // The same containment as every CHAR_FAKE_* seam: never under a production
    // build. check:env refuses it in a staging/production env file first.
    if (process.env.NODE_ENV === "production") {
      throw new CsamProviderError("misconfig", "CHAR_CSAM_PROVIDER=fake is refused under NODE_ENV=production");
    }
    return { name: "fake" };
  }
  if (name === "photodna") {
    const key = (process.env.PHOTODNA_SUBSCRIPTION_KEY ?? "").trim();
    if (key === "") {
      throw new CsamProviderError(
        "misconfig",
        "PHOTODNA_SUBSCRIPTION_KEY is REQUIRED while CHAR_CSAM_PROVIDER=photodna",
      );
    }
    const url = (process.env.PHOTODNA_MATCH_URL ?? "").trim() || PHOTODNA_DEFAULT_MATCH_URL;
    if (!/^https:\/\//.test(url)) {
      throw new CsamProviderError("misconfig", `PHOTODNA_MATCH_URL must be an https URL (got "${url}")`);
    }
    return { name: "photodna", key, url };
  }
  throw new CsamProviderError(
    "misconfig",
    `CHAR_CSAM_PROVIDER="${name}" is not a provider — expected ${CSAM_PROVIDER_NAMES.join(" | ")}`,
  );
}

/** For the moderation boot gate: every reason the configured provider could
 *  not be constructed, as messages (empty = fine). */
export function csamProviderConfigProblems(): string[] {
  try {
    readConfig();
    return [];
  } catch (err) {
    return [err instanceof Error ? err.message : String(err)];
  }
}

/** The configured provider's name for the boot report; never throws. */
export function csamProviderName(): string {
  try {
    return readConfig().name;
  } catch {
    return "unconfigured";
  }
}

/** The configured provider. Throws a `misconfig` CsamProviderError when the
 *  env can't name a usable one — the screen turns that into a refused upload. */
export function csamProvider(): CsamProvider {
  const cfg = readConfig();
  return cfg.name === "fake" ? FAKE_PROVIDER : photoDnaProvider(cfg.key, cfg.url);
}

// ── PhotoDNA ─────────────────────────────────────────────────────────────────

/** PhotoDNA refuses images under this edge (Status 3208) and bodies over 4 MB. */
const PHOTODNA_MIN_EDGE = 160;
/** A perceptual hash needs nothing like full resolution (Wikimedia posts
 *  250 px thumbnails); 1024 keeps every re-encoded upload far under 4 MB. */
const PHOTODNA_PROBE_MAX_EDGE = 1024;
const PHOTODNA_PROBE_JPEG_QUALITY = 85;
const PHOTODNA_STATUS_OK = 3000;

const PhotoDnaResponse = z.object({
  Status: z.object({ Code: z.number(), Description: z.string().nullable().optional() }),
  IsMatch: z.boolean(),
  TrackingId: z.string().nullable().optional(),
});

/** The bytes we POST: the re-encoded upload bounded to PhotoDNA's envelope. */
export async function photoDnaProbeImage(bytes: Uint8Array): Promise<Buffer> {
  const img = sharp(bytes);
  const { width = 0, height = 0 } = await img.metadata();
  const tooSmall = Math.min(width, height) < PHOTODNA_MIN_EDGE;
  return img
    .resize(
      tooSmall
        ? { width: PHOTODNA_MIN_EDGE, height: PHOTODNA_MIN_EDGE, fit: "outside" }
        : {
            width: PHOTODNA_PROBE_MAX_EDGE,
            height: PHOTODNA_PROBE_MAX_EDGE,
            fit: "inside",
            withoutEnlargement: true,
          },
    )
    .jpeg({ quality: PHOTODNA_PROBE_JPEG_QUALITY })
    .toBuffer();
}

function photoDnaProvider(key: string, url: string): CsamProvider {
  return {
    name: "photodna",
    async match(bytes, signal) {
      const body = await photoDnaProbeImage(bytes);
      let res: Response;
      try {
        res = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "image/jpeg",
            "Ocp-Apim-Subscription-Key": key,
          },
          // A fresh Uint8Array: fetch's BodyInit rejects Node's Buffer type.
          body: new Uint8Array(body),
          signal,
        });
      } catch (err) {
        // Our abort, DNS, reset, refused — the vendor is unreachable.
        throw new CsamProviderError("infra", `PhotoDNA unreachable: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (res.status === 429 || res.status >= 500) {
        throw new CsamProviderError("infra", `PhotoDNA answered HTTP ${res.status}`);
      }
      if (res.status !== 200) {
        // 401/403 = the key; 400/404/415 = the request WE built. Never "down".
        throw new CsamProviderError("misconfig", `PhotoDNA rejected the request: HTTP ${res.status}`);
      }
      const parsed = PhotoDnaResponse.safeParse(await res.json().catch(() => null));
      if (!parsed.success) {
        throw new CsamProviderError("misconfig", "PhotoDNA returned a body this adapter does not recognise");
      }
      const { Status, IsMatch, TrackingId } = parsed.data;
      if (Status.Code !== PHOTODNA_STATUS_OK) {
        // 3206/3208/3209 mean the probe we sent is outside the envelope; 3002/
        // 3004 mean the request shape is. Both are ours to fix.
        throw new CsamProviderError(
          "misconfig",
          `PhotoDNA Status ${Status.Code}: ${Status.Description ?? "(no description)"}`,
        );
      }
      return IsMatch ? { verdict: "match", providerRef: TrackingId ?? null } : { verdict: "clear" };
    },
  };
}

// ── Fake (dev/test) ──────────────────────────────────────────────────────────
// Matches by a MAGIC MARKER that survives the re-encode: the image's top-left
// AND bottom-right pixels are exactly one of these colours. No fixture holds
// real material; a plain image is always "clear". Each kind drives one branch
// of the screen so a single booted server exercises every outcome.

export const FAKE_CSAM_MARKERS = {
  match: [255, 0, 255],
  infra: [0, 255, 255],
  misconfig: [255, 255, 0],
} as const;
export type FakeCsamMarker = keyof typeof FAKE_CSAM_MARKERS;

async function fakeMarker(bytes: Uint8Array): Promise<FakeCsamMarker | null> {
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const px = (i: number) => [data[i], data[i + 1], data[i + 2]];
  const first = px(0);
  const last = px((info.width * info.height - 1) * info.channels);
  for (const [kind, rgb] of Object.entries(FAKE_CSAM_MARKERS) as Array<[FakeCsamMarker, readonly number[]]>) {
    if (rgb.every((c, i) => first[i] === c && last[i] === c)) return kind;
  }
  return null;
}

const FAKE_PROVIDER: CsamProvider = {
  name: "fake",
  async match(bytes) {
    switch (await fakeMarker(bytes)) {
      case "match":
        return { verdict: "match", providerRef: "fake-track-id" };
      case "infra":
        throw new CsamProviderError("infra", "fake provider: simulated timeout");
      case "misconfig":
        throw new CsamProviderError("misconfig", "fake provider: simulated rejected credential (401)");
      case null:
        return { verdict: "clear" };
    }
  },
};

/** A solid PNG carrying one fake marker (every pixel is the colour, so the
 *  top-left/bottom-right rule holds through any crop or re-encode) — the
 *  fixture every suite uploads. `null` builds a plain image that clears. */
export function fakeCsamFixturePng(kind: FakeCsamMarker | null, edge = 200): Promise<Buffer> {
  const [r, g, b] = kind ? FAKE_CSAM_MARKERS[kind] : [64, 128, 192];
  return sharp({ create: { width: edge, height: edge, channels: 3, background: { r, g, b } } })
    .png()
    .toBuffer();
}

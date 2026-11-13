"use client";

// The character publish FLOW (community slice 5a — architecture §3.1/§10.1/§10.2),
// built to the same shape as `persona-publish-flow.tsx`: confirm
// (IrreversibilityModal) → §10.2 avatar gate → inline generation. One component,
// N mounts — the library ⋯ menu mounts it today, and the editor / studio can
// mount the same thing later without re-implementing the gate.
//
// Two things are specific to characters and load-bearing:
//   • the REMIXABLE-FOREVER notice (decision 7) is a consequence line, not fine
//     print: "anyone can make their own version" is the thing a creator most
//     needs to have understood before the button, and it can never be walked back;
//   • the §10.2 gate has NO "publish without an avatar" escape (personas do).
//     §10.2 is explicit that an imported character MUST get a generated avatar
//     first, and a character page without a portrait is not a product. So the
//     gate offers exactly one way forward — generate or pick one, in place.
//
// Slice 5b adds the H2 DISTINCTNESS gate as a third step, on the same principle
// as the avatar gate: a server refusal that the modal RESOLVES rather than
// reports. Speed is the design constraint (H2: "this is the moment users
// abandon"), so a duplication hit costs one screen and a few taps — the rename
// is one tap, the avatar reuses the very same 2c picker already mounted below,
// and neither ever leaves the flow.

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ApiError, apiSend } from "@/lib/api-client";
import { IdeaQuote } from "@/app/(app)/ideas/creator-states";
import {
  CharacterPublishedSchema,
  DistinctnessRefusalSchema,
  ImagePublishedSchema,
  type CharacterPublished,
  type DistinctnessHit,
} from "@/lib/community/validators";
import { UNLOCK_PRICE_POINTS_MICRO, formatPriceUsd } from "@/lib/community/character-pricing";
import { Button, buttonVariants } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { characterEditorUrl } from "@/lib/app-urls";
import { refetchMoments } from "@/lib/moments/refetch";
import { IrreversibilityModal } from "@/components/community/irreversibility-modal";
import { AvatarGenerationModal } from "@/components/images/avatar-generation-modal";
import { FadeInImage, InitialsArt } from "@/components/fade-in-image";
import {
  ADMIN_COMMUNITY_CHARACTERS_API,
  COMMUNITY_IMAGES_API,
  communityCharacterPublishApi,
  imageAvatarApi,
} from "@/lib/api-urls";

/** What `POST /api/community/images` hands back — the second half of a
 *  combined character + image publish. */
export type ImagePublished = { publicId: string; url: string };

/** What the flow needs to know about the character being published. */
export interface CharacterPublishTarget {
  /** The character's humane SHORT ref — §10 A2's one id: what the character API,
   *  the user publish door and the admin publish door all take. */
  ref: string;
  name: string;
  description: string;
  personality: string;
  tags: string[];
  /** Null = the character has no portrait yet (VT-120): the previews show its
   *  initials and the portrait gate asks for a first one. */
  avatarPath: string | null;
  /** The idea the character was built under — it goes public WITH the card
   *  (2026-09-26), so the confirm step says so. Templated for display by the
   *  caller. Absent/null: not built from an idea (or the mount can't know). */
  originIdea?: string | null;
}

export interface CharacterPublishFlowProps {
  character: CharacterPublishTarget;
  /** The signed-in identity the publish will be attributed to. */
  publisher: { name: string; handle: string | null };
  /** 1 = first publish; >1 = publishing an update as that version. */
  nextSeq: number;
  /**
   * Current studio opt-in (slice 4) — the checkbox's initial state on a
   * REPUBLISH, so the flow shows (and keeps) what the creator already chose.
   * A first publish ignores it and pre-checks the box instead. The server
   * treats the field as sticky; this component always sends its checkbox
   * state.
   */
  allowImageGeneration: boolean;
  /**
   * §10.2 answered SERVER-SIDE by the mount (the same `avatarIsGenerated`
   * predicate the publish route refuses on). `false` = the portrait is an
   * upload/import, so the flow opens AT the avatar step — the prerequisite
   * first, then the one consent, then the publish — instead of letting the
   * user agree, post, and be bounced. Omitted = unknown: the confirm opens
   * and the server's refusal still routes to the gate, exactly as before.
   */
  avatarGenerated?: boolean;
  /** Mounting with `active` starts at the confirm step with fresh state. */
  active: boolean;
  /**
   * Offer the §10.2 provenance waiver at the avatar gate (admin curation).
   * Server-gated by `isActiveAdmin` at the mount site; `POST /api/admin/community/characters`
   * is `withAdmin`, so a forged `true` buys nothing. This is what replaced the
   * separate "Publish to Discover" menu item: the same waiver, offered at the
   * moment it is needed rather than as a second look-alike door.
   */
  adminBypass?: boolean;
  /**
   * Present = this viewer may put a price on the character (server-gated at the
   * mount, like `adminBypass`; the route answers 403 to anyone else who sends
   * one). `current` is the publication's list price today — null for free or a
   * first publish — and seeds the select. Absent: no select, and no price is
   * sent, so the server keeps whatever the publication has.
   */
  pricing?: { current: number | null };
  /**
   * Publish THIS image right after the character, as one decision (the image
   * page's "publish the character first" case): the confirm step previews both,
   * lists both sets of consequences, and the button says so. The character call
   * is permanent the moment it succeeds, so a failed image half is reported as
   * exactly that and a retry redoes only the image. The §10.2 / H2 gates are
   * unchanged — they only appear when the server refuses the character.
   */
  alsoPublishImage?: { id: string; url: string; explicit: boolean };
  /**
   * Open straight at a GATE instead of the confirm — for a host that already
   * took the user's consent (the chat publish modal's one-button flow) and got
   * the server's refusal back: `avatarGate` for `avatar_not_generated`,
   * `distinctness` (with the refusal's `hit`) for `remix_not_distinct`. The
   * gate then publishes the character itself, exactly as when reached from
   * the confirm. Default: the confirm.
   */
  entry?: { step: "avatarGate" } | { step: "distinctness"; hit: DistinctnessHit };
  onClose: () => void;
  /** `image` is present only for a combined publish (`alsoPublishImage`). */
  onPublished: (res: CharacterPublished, image?: ImagePublished) => void;
}

export function CharacterPublishFlow(props: CharacterPublishFlowProps) {
  // Mount-per-activation (the IrreversibilityModal pattern): state is fresh
  // every time the flow opens.
  if (!props.active) return null;
  return <Flow {...props} />;
}

type Step = "confirm" | "avatarGate" | "generate" | "distinctness";

function Flow({
  character,
  publisher,
  nextSeq,
  allowImageGeneration,
  onClose,
  onPublished,
  adminBypass = false,
  pricing,
  alsoPublishImage,
  entry,
  avatarGenerated,
}: CharacterPublishFlowProps) {
  const router = useRouter();
  // §10.2 as the flow knows it: refused by the server (`entry`), answered up
  // front by the mount (`avatarGenerated`), or unknown (treated as fine — the
  // server's refusal still routes to the gate). Flips true on apply.
  const [avatarOk, setAvatarOk] = React.useState(
    entry?.step === "avatarGate" ? false : avatarGenerated !== false,
  );
  // Known-imported portrait → the picker is the FIRST screen (prerequisite,
  // then the one consent, then publish). Admins get the intermediate gate
  // screen because that is where the curation waiver lives.
  const startedAtGate = !entry && avatarGenerated === false;
  const [step, setStep] = React.useState<Step>(
    entry?.step ?? (startedAtGate ? (adminBypass ? "avatarGate" : "generate") : "confirm"),
  );
  // Set by a successful apply so the picker's trailing onClose (it calls
  // onApply THEN onClose) is told apart from a real cancel.
  const appliedRef = React.useRef(false);
  // A combined publish that got the character through but not the image: the
  // character is public now (permanent), so a retry must not POST it again.
  const characterDone = React.useRef<CharacterPublished | null>(null);
  // The studio opt-in (slice 4). Seeded with the live value so a republish
  // keeps the creator's earlier choice unless they flip it here.
  // FIRST publish: pre-checked — the creator is looking straight at the
  // checkbox, so a default-on nudge with honest copy is still informed
  // consent, and it's what grows the generable set (the stored DB default
  // stays false: nothing is ever opted in without a human seeing this).
  // Republish: whatever the catalog currently says.
  const [allowGen, setAllowGen] = React.useState(nextSeq > 1 ? allowImageGeneration : true);
  // The list price (µUSD; null = free). Sent ONLY when this viewer may price.
  const [priceMicro, setPriceMicro] = React.useState<number | null>(pricing?.current ?? null);
  const canPrice = pricing !== undefined;
  const [bypassing, setBypassing] = React.useState(false);
  const [bypassError, setBypassError] = React.useState<string | null>(null);
  // What the H2 refusal sent along: the original to compare against. Held so
  // the resolution screen can render without a second round-trip.
  const [hit, setHit] = React.useState<DistinctnessHit | null>(
    entry?.step === "distinctness" ? entry.hit : null,
  );
  const name = character.name;
  // The avatar as the flow currently knows it — replaced in place when the
  // picker applies a new one, so both gates' previews show what will publish
  // instead of the snapshot this component was mounted with.
  const [avatarPath, setAvatarPath] = React.useState(character.avatarPath);
  // Which gate opened the picker, so "Back"/cancel returns to the right one.
  const [avatarFrom, setAvatarFrom] = React.useState<"avatarGate" | "distinctness">("avatarGate");
  const isRepublish = nextSeq > 1;

  /** Publish; `false` = the H2 gate stopped it and the flow moved to the
   *  resolution step (a fork in the flow, not a failure). Anything else throws
   *  and is shown in place. */
  const publish = React.useCallback(async (): Promise<boolean> => {
    try {
      const res =
        characterDone.current ??
        (await apiSend(
          "POST",
          communityCharacterPublishApi,
          { characterRef: character.ref, allowImageGeneration: allowGen, ...(canPrice ? { priceMicro } : {}) },
          CharacterPublishedSchema,
        ));
      characterDone.current = res;
      let image: ImagePublished | undefined;
      if (alsoPublishImage) {
        try {
          image = await apiSend(
            "POST",
            COMMUNITY_IMAGES_API,
            { imageRef: alsoPublishImage.id },
            ImagePublishedSchema,
          );
        } catch (err) {
          // Honest partial progress: the character IS published. Refresh so the
          // page shows that, and say what is left — a retry redoes only the image.
          router.refresh();
          const base =
            err instanceof ApiError && err.code === "email_unverified"
              ? "verify your email address to publish images."
              : err instanceof Error && err.message
                ? err.message
                : "couldn't publish the image.";
          throw new Error(
            `${character.name} is published. The image didn't go through — ${base} Try again to publish just the image.`,
          );
        }
      }
      router.refresh();
      // "Now showing" lands on THIS page (decision 5): the first publish's
      // achievement row is committed before the POST returned. An update can
      // unlock nothing, so it spends no GET. The modal hold shelves the toast
      // until the caller closes the flow in `onPublished`.
      if (!isRepublish) refetchMoments();
      onPublished(res, image);
      return true;
    } catch (err) {
      // The H2 gate is a fork in the flow, not an error to display — but only
      // when the refusal actually carried the material to resolve it (rule 4:
      // the body is safeParsed, never trusted by shape).
      if (err instanceof ApiError && err.code === "remix_not_distinct") {
        const parsed = DistinctnessRefusalSchema.safeParse(err.body);
        if (parsed.success) {
          setHit(parsed.data.distinctness);
          setStep("distinctness");
          return false;
        }
      }
      throw err;
    }
  }, [character.ref, character.name, allowGen, canPrice, priceMicro, router, onPublished, alsoPublishImage, isRepublish]);

  /**
   * The admin curation waiver: publish through the admin door, which runs the
   * SAME core with `avatarGate: false`. Everything else — the §10.1 safety
   * screen, the H2 distinctness gate, version rows — is identical, so this skips
   * provenance and nothing more.
   */
  const publishAsAdmin = React.useCallback(async () => {
    setBypassing(true);
    setBypassError(null);
    try {
      const res = await apiSend(
        "POST",
        // The admin door is a COLLECTION POST now, same body shape as the
        // user-facing one above — a different GATE, not a different call.
        ADMIN_COMMUNITY_CHARACTERS_API,
        { characterRef: character.ref, ...(canPrice ? { priceMicro } : {}) },
        CharacterPublishedSchema,
      );
      router.refresh();
      onPublished(res);
    } catch (err) {
      setBypassing(false);
      setBypassError(
        err instanceof ApiError ? err.message : "Couldn't publish. Try again."
      );
    }
  }, [character.ref, canPrice, priceMicro, router, onPublished]);

  // The price, for a viewer who may set one. Rendered on BOTH screens a publish
  // can leave from: the confirm step, and the portrait gate — an admin
  // publishing an imported character goes out through that gate's waiver and
  // never sees the confirm step, and that is exactly the curated catalog.
  const priceField = canPrice ? (
    <label className="mt-3 flex items-start justify-between gap-3 rounded-lg border bg-muted/20 p-3">
      <span className="min-w-0">
        <span className="block text-sm font-medium">Price</span>
        <span className="block text-xs leading-relaxed text-muted-foreground">
          Free, or a one-time unlock. People who haven’t unlocked {name} see its page, stories and
          images, but not its description, and can’t chat with or copy it. A free character can get a
          price only while nobody else holds a copy.
        </span>
      </span>
      <select
        value={priceMicro === null ? "free" : String(priceMicro)}
        onChange={(e) => setPriceMicro(e.target.value === "free" ? null : Number(e.target.value))}
        className="h-9 shrink-0 rounded-md border border-input bg-background px-2 text-base sm:text-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      >
        <option value="free">Free</option>
        {UNLOCK_PRICE_POINTS_MICRO.map((p) => (
          <option key={p} value={p}>
            {formatPriceUsd(p)}
          </option>
        ))}
      </select>
    </label>
  ) : null;

  const preview = (
    <>
      <div className="flex items-start gap-3 rounded-lg border bg-muted/30 p-3">
        <span className="relative block h-16 w-12 shrink-0 overflow-hidden rounded-md border border-border">
          <FadeInImage
            src={avatarPath}
            alt=""
            fallback={<InitialsArt name={name} className="text-sm" />}
            className="h-full w-full object-cover"
          />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{name}</p>
          <p className="line-clamp-3 text-xs leading-relaxed text-muted-foreground">
            {character.description || <span className="italic">No description.</span>}
          </p>
          <p className="mt-1.5 text-[11px] text-muted-foreground/70">
            published as{" "}
            <span className="font-medium text-muted-foreground">
              {publisher.name}
              {publisher.handle ? ` · @${publisher.handle}` : ""}
            </span>
          </p>
        </div>
      </div>
      {character.originIdea ? (
        <p className="ph-no-capture mt-2 text-xs leading-relaxed text-muted-foreground">
          The idea it was built from goes public too:{" "}
          <IdeaQuote className="text-foreground/90">{character.originIdea}</IdeaQuote>
        </p>
      ) : null}
      {/* The studio opt-in (slice 4) — an ordinary setting, not a consequence:
          it's reversible (any later publish can flip it), so it lives with the
          preview rather than in the irreversible-consequences list. This
          checkbox is also the discovery nudge that grows the generable set. */}
      <label className="mt-3 flex cursor-pointer items-start gap-2.5 rounded-lg border bg-muted/20 p-3">
        <input
          type="checkbox"
          checked={allowGen}
          onChange={(e) => setAllowGen(e.target.checked)}
          className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
        />
        <span className="min-w-0">
          <span className="block text-sm font-medium">
            Let anyone generate images of {name} in the Studio
          </span>
          <span className="block text-xs leading-relaxed text-muted-foreground">
            Lists {name} in the Studio’s community browse; people generate from their own
            copy — your character is never changed. Turn it off anytime by publishing again:
            {" "}{name} leaves the browse instantly and others can no longer publish new images
            to the gallery (their private copies keep working).
          </span>
        </span>
      </label>
      {priceField}
      {alsoPublishImage ? (
        // The second thing this one decision publishes — the image, in the
        // same shape the image-only confirm previews it.
        <div className="mt-3 flex items-center gap-3.5 rounded-lg border bg-muted/40 p-3">
          {/* eslint-disable-next-line @next/next/no-img-element -- authorizing route. */}
          <img
            src={alsoPublishImage.url}
            alt=""
            width={54}
            height={72}
            className="h-[72px] w-[54px] shrink-0 rounded-lg border border-border object-cover"
          />
          <div className="flex min-w-0 flex-col gap-1.5 text-sm">
            <span className="truncate font-medium">and this image of {name}</span>
            <span className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-muted-foreground">
              appears in:
              <span className="rounded border border-border px-1.5 py-px text-foreground/85">
                gallery
              </span>
              <span className="rounded border border-border px-1.5 py-px text-foreground/85">
                your profile
              </span>
            </span>
            {alsoPublishImage.explicit ? (
              <span className="w-fit rounded border border-border px-1.5 py-px font-mono text-[10px] text-foreground/85">
                flagged 18+ at generation
              </span>
            ) : (
              <span className="w-fit rounded border border-success/40 bg-success/10 px-1.5 py-px font-mono text-[10px] text-success">
                flagged safe at generation
              </span>
            )}
          </div>
        </div>
      ) : null}
    </>
  );
  const confirmLabel = alsoPublishImage
    ? "Publish both"
    : isRepublish
      ? `Publish v${nextSeq}`
      : "Publish character";

  return (
    <>
      <IrreversibilityModal
        open={step === "confirm"}
        onClose={onClose}
        title={
          alsoPublishImage
            ? `Publish ${character.name} and this image — permanently`
            : isRepublish
              ? "Publish an update — permanently"
              : "Publish this character — permanently"
        }
        preview={preview}
        consequences={[
          { icon: "✕", tone: "danger", text: <>Can <strong>never</strong> be made private again.</> },
          {
            icon: "↗",
            text: (
              <>
                <strong>Anyone can remix it</strong> — make their own version, keeping a permanent
                “remixed from {character.name}” credit back to you.
              </>
            ),
          },
          { icon: "✕", tone: "danger", text: "Deleting later leaves a permanent, attributed tombstone." },
          {
            icon: "⎘",
            text: (
              <>
                This becomes <strong>version {nextSeq}</strong> — future edits publish as new
                versions. Every version stays public and chattable, and updating never changes
                anyone’s existing chats.
              </>
            ),
          },
          ...(alsoPublishImage
            ? [
                {
                  icon: "◱",
                  text: "The image is public and attributed to you; it can't be unpublished, and deleting it later leaves an attributed record.",
                },
              ]
            : []),
        ]}
        agreeLabel="I understand publishing is permanent."
        confirmLabel={confirmLabel}
        onConfirm={async () => {
          try {
            await publish();
          } catch (err) {
            // The §10.2 gate is a fork in the flow, not an error to display.
            if (err instanceof ApiError && err.code === "avatar_not_generated") {
              setStep("avatarGate");
              return;
            }
            throw err; // screen refusal / already public / outage — shown in place
          }
        }}
      />

      {/* §10.2 avatar gate. One way forward, and it is never a dead end: the
          shared 2c modal generates in place OR picks from images the user
          already has of this character. */}
      <Modal
        open={step === "avatarGate"}
        onClose={onClose}
        title="This character needs a portrait made on Char"
        className="sm:max-w-md"
      >
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            <span className="font-medium text-foreground">{character.name}</span>’s portrait was
            uploaded, and public art has to be generated here — it keeps other people’s photos
            and other artists’ work off public pages, and every image made here is checked
            first. One click creates one from the card, or pick one you already made.
          </p>
          {bypassError ? (
            <p role="alert" className="text-sm text-destructive">
              {bypassError}
            </p>
          ) : null}
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose} disabled={bypassing}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={bypassing}
              onClick={() => {
                setAvatarFrom("avatarGate");
                setStep("generate");
              }}
            >
              Choose a portrait
            </Button>
          </div>
          {/* The curation waiver, offered HERE — at the wall — instead of as a
              second look-alike "Publish" in the ⋯ menu. Admin-only; the route
              is withAdmin regardless. Tertiary row: three buttons don't fit the
              max-w-md footer, and the waiver shouldn't compete with the real
              way forward anyway. */}
          {adminBypass ? priceField : null}
          {adminBypass ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full text-muted-foreground"
              onClick={() => void publishAsAdmin()}
              disabled={bypassing}
              title="Admin curation: publish without the generated-avatar requirement"
            >
              {bypassing ? "Publishing…" : "Publish anyway (admin)"}
            </Button>
          ) : null}
        </div>
      </Modal>

      {/* H2 duplication hit — resolved INLINE (wireframe §06): the side-by-side,
          a hand-off to the editor, and the same picker as above. Publish stays
          available throughout; the server re-runs the gate, so the only thing
          that can "enable" it is a change that really happened. */}
      {hit ? (
        <DistinctnessStep
          open={step === "distinctness"}
          onClose={onClose}
          hit={hit}
          name={character.name}
          avatarPath={avatarPath}
          onPickAvatar={() => {
            setAvatarFrom("distinctness");
            setStep("generate");
          }}
          characterRef={character.ref}
          onPublish={publish}
          confirmLabel={confirmLabel}
        />
      ) : null}

      <AvatarGenerationModal
        open={step === "generate"}
        // The modal calls onApply THEN onClose on success, so a successful apply
        // has already moved us on — `appliedRef` tells that trailing close from
        // a real cancel. A cancel returns to the gate that opened the picker; when
        // the picker WAS the first screen there is nothing behind it, so it
        // closes the flow.
        onClose={() => {
          if (appliedRef.current) {
            appliedRef.current = false;
            return;
          }
          if (startedAtGate && !adminBypass) onClose();
          else setStep((prev) => (prev === "generate" ? avatarFrom : prev));
        }}
        // The why-card + "start from the current portrait" belong to the §10.2
        // entry only; the H2 entry's portrait may well be generated already.
        // No portrait at all is not "uploaded": the why-card would say so over
        // a broken image. The gate's own `reason` covers a first portrait.
        portrait={avatarPath ? { url: avatarPath, uploaded: !avatarOk } : undefined}
        // A publish flow has no free-text lever: one click, server-side.
        create={{
          characterRef: character.ref,
          onApplied: (res) => {
            appliedRef.current = true;
            setAvatarPath(res.avatarUrl);
            setAvatarOk(true);
            router.refresh();
            setStep(avatarFrom === "distinctness" ? "distinctness" : "confirm");
          },
        }}
        title={`A portrait for ${name}`}
        subject={{
          kind: "character",
          ref: character.ref,
          name,
          description: character.description,
          personality: character.personality,
          tags: character.tags.join(", "),
        }}
        reason={
          avatarFrom === "distinctness"
            ? "A remix needs its own name or its own portrait."
            : "Publishing needs a generated portrait."
        }
        onApply={async (image) => {
          // The §10.3 crossover: this COPIES the bytes into the avatar store as a
          // new card snapshot, which is what makes the provenance hash match on
          // the next attempt (and what keeps the avatar alive if the generated
          // image is later deleted).
          await apiSend("POST", imageAvatarApi(image.id), {
            characterRef: character.ref,
          });
          appliedRef.current = true;
          setAvatarPath(image.url);
          setAvatarOk(true);
          router.refresh();
          setStep(avatarFrom === "distinctness" ? "distinctness" : "confirm");
        }}
      />
    </>
  );
}

/**
 * The H2 resolution step (wireframe §06), for a remix that is still the same
 * CHARACTER as its original — same content and portrait, whatever it is named.
 *
 * Two fixes, either of which is enough: edit the character (a hand-off to the
 * editor — the change has to be real, so it is not made here), or give it a new
 * portrait through the picker that is already mounted for the §10.2 gate. There
 * is deliberately NO rename here: the name is not what tells two characters
 * apart, and a one-tap rename used to be exactly how identical copies went
 * public. Publish is never disabled on a client guess: the server re-runs the
 * gate, and a second hit says so instead of pretending nothing happened.
 */
function DistinctnessStep({
  open,
  onClose,
  hit,
  name,
  avatarPath,
  characterRef,
  onPickAvatar,
  onPublish,
  confirmLabel,
}: {
  open: boolean;
  onClose: () => void;
  hit: DistinctnessHit;
  name: string;
  avatarPath: string | null;
  characterRef: string;
  onPickAvatar: () => void;
  onPublish: () => Promise<boolean>;
  confirmLabel: string;
}) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // What the gate refused — the avatar at mount matched the original, so any
  // later value means the picker applied a new one. Drives the §06 ✓ state
  // only; the server re-runs the real gate on Publish. State-captured (not a
  // ref): it is read during render.
  const [initialAvatar] = React.useState(avatarPath);
  const avatarDiffers = avatarPath !== initialAvatar;

  async function publish() {
    setBusy(true);
    setError(null);
    try {
      const ok = await onPublish();
      if (!ok) {
        setError(
          "Still the same character as the original — change something about it, or its portrait, then publish.",
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      // §06: the amber ! header — this is an unresolved gate, not a failure.
      title={
        <span className="flex items-center gap-2.5">
          <span
            aria-hidden
            className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md border border-warning/40 bg-warning/15 text-xs text-warning"
          >
            !
          </span>
          Make it your own
        </span>
      }
      className="sm:max-w-lg"
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          {/* Publish stays live: an edit made in the editor is invisible to this
              modal, so a disabled button would lock out the honest path. The
              server re-runs the real gate either way. */}
          <Button type="button" onClick={() => void publish()} disabled={busy}>
            {busy ? "Working…" : confirmLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {avatarDiffers ? (
          <p className="flex items-center gap-2.5 rounded-lg border border-success/40 bg-success/8 px-3 py-2 text-sm">
            <span
              aria-hidden
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-success/15 text-xs text-success"
            >
              ✓
            </span>
            <span>The portrait is new — good to go.</span>
          </p>
        ) : (
          // Amber, not red: unresolved is a pending state, and red is reserved
          // for the destructive moment (hi-fi README §Color semantics).
          <p
            role="alert"
            className="flex items-center gap-2.5 rounded-lg border border-warning/35 bg-warning/8 px-3 py-2 text-sm"
          >
            <span
              aria-hidden
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-[1.5px] border-warning/60 text-xs text-warning"
            >
              !
            </span>
            <span>
              Still the same as <strong>{hit.original.name}</strong>. A remix needs to be your
              own before it goes public — change the character, or give it a new portrait. A
              new name alone isn’t enough.
            </span>
          </p>
        )}

        {/* Side by side: yours vs the original (wireframe §06) — yours carries
            the amber tint until it differs. */}
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3">
          <Side label="yours" name={name} avatarPath={avatarPath} pending={!avatarDiffers} />
          <span aria-hidden className={avatarDiffers ? "text-lg text-muted-foreground" : "text-lg text-warning"}>
            ≈
          </span>
          <Side
            label="original"
            name={hit.original.name}
            avatarPath={hit.original.avatarPath}
            href={hit.original.url}
          />
        </div>

        {/* Fix 1 — the character itself, in the editor. */}
        <div className="space-y-1.5">
          <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Character
          </span>
          <p className="text-sm text-muted-foreground">
            Change the description, personality, greeting — anything that makes it yours — then
            come back and publish.
          </p>
          <Link
            href={characterEditorUrl(characterRef)}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Edit character →
          </Link>
        </div>

        {/* Fix 2 — the portrait, through the same picker the §10.2 gate uses.
            Violet: the ✦ wand is the remix family's hue. */}
        <div className="space-y-1.5">
          <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Portrait
            <FixMark done={avatarDiffers} />
          </span>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={onPickAvatar}
              className="border-remix/45 bg-remix/10 text-remix hover:bg-remix/15 hover:text-remix"
            >
              ✦ Generate or pick a new portrait
            </Button>
          </div>
        </div>

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

/** The per-fix state dot (§06): amber ! while that half still matches the
 *  original, green ✓ once it differs. */
function FixMark({ done }: { done: boolean }) {
  return done ? (
    <span
      aria-hidden
      className="flex h-4 w-4 items-center justify-center rounded-full bg-success/15 text-[10px] text-success"
    >
      ✓
    </span>
  ) : (
    <span
      aria-hidden
      className="flex h-4 w-4 items-center justify-center rounded-full border-[1.5px] border-warning/60 text-[10px] text-warning"
    >
      !
    </span>
  );
}

function Side({
  label,
  name,
  avatarPath,
  href,
  pending = false,
}: {
  label: string;
  name: string;
  avatarPath: string | null;
  href?: string;
  /** §06: the "yours" card carries the amber tint while it still matches. */
  pending?: boolean;
}) {
  const body = (
    <span
      className={
        pending
          ? "flex min-w-0 items-center gap-2.5 rounded-lg border border-warning/40 bg-warning/6 p-2.5"
          : "flex min-w-0 items-center gap-2.5 rounded-lg border bg-muted/30 p-2.5 opacity-90"
      }
    >
      <span className="relative block h-12 w-9 shrink-0 overflow-hidden rounded-md border border-border">
        <FadeInImage
          src={avatarPath}
          alt=""
          fallback={<InitialsArt name={name} className="text-xs" />}
          className="h-full w-full object-cover"
        />
      </span>
      <span className="flex min-w-0 flex-col">
        <span
          className={
            pending
              ? "text-[10px] font-semibold uppercase tracking-wide text-warning"
              : "text-[10px] uppercase tracking-wide text-muted-foreground/70"
          }
        >
          {label}
        </span>
        <span className="truncate text-sm font-medium">{name}</span>
      </span>
    </span>
  );
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className="min-w-0">
      {body}
    </a>
  ) : (
    <span className="min-w-0">{body}</span>
  );
}

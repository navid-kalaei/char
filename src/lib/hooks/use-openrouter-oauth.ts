"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { apiGet, apiSend } from "@/lib/api-client";
import { ConnectionKeysSchema, OAuthExchangeSchema } from "@/lib/validators";
import type { KeyState, OAuthState } from "@/lib/connection/connection-types";
import { CONNECTION_PATH } from "@/lib/app-urls";
import { CONNECTION_KEY_API, CONNECTION_OAUTH_OPENROUTER_API } from "@/lib/api-urls";

const VERIFIER_STORAGE_KEY = "char_openrouter_code_verifier";

/** PKCE: a high-entropy random verifier (base64url, ~43 chars). */
function generateCodeVerifier(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes.buffer);
}

/** PKCE S256 challenge: base64url(SHA-256(verifier)). */
async function generateCodeChallenge(verifier: string): Promise<string> {
  // `crypto.subtle` exists only in a secure context (https / localhost). Over
  // plain http (a phone on a dev server) it is undefined, which read as
  // "Cannot read properties of undefined (reading 'digest')".
  if (!crypto.subtle) throw new Error("Connecting OpenRouter needs a secure (https) page.");
  const data = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return base64UrlEncode(digest);
}

function base64UrlEncode(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let str = "";
  for (const b of bytes) str += String.fromCharCode(b);
  return btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * The OpenRouter OAuth (PKCE) flow, self-contained: generate a verifier, bounce
 * to the authorize page, and on return exchange the `?code=` for a server-side
 * key. `isOpenRouter` gates `authorize()` (so it no-ops for other providers);
 * `onAuthorized` fires after a successful exchange with the freshly-fetched
 * keys (the caller flips the form to OpenRouter and reflects the new key).
 */
export function useOpenRouterOAuth({
  isOpenRouter,
  onAuthorized,
}: {
  isOpenRouter: boolean;
  onAuthorized: (keys: KeyState | undefined) => void;
}): { oauth: OAuthState; authorize: () => Promise<void> } {
  const [oauth, setOauth] = useState<OAuthState>({ kind: "idle" });

  // Kick off the OAuth (PKCE) flow — generate a verifier, stash it, and bounce
  // to the provider's authorize page. On return we land back here with ?code=.
  async function authorize() {
    if (!isOpenRouter) return;
    try {
      setOauth({ kind: "redirecting" });
      const verifier = generateCodeVerifier();
      const challenge = await generateCodeChallenge(verifier);
      window.localStorage.setItem(VERIFIER_STORAGE_KEY, verifier);
      // The PKCE return target. It moved with the page (`/connection` →
      // `/settings/connection`, §13), and OpenRouter validates it against the
      // value configured in THEIR dashboard — so this change is only half the
      // edit; see docs/operations/deployment.md. Built from CONNECTION_PATH so
      // the code half can never drift from the route.
      const callbackUrl = `${window.location.origin}${CONNECTION_PATH}`;
      window.location.href =
        `https://openrouter.ai/auth?callback_url=${encodeURIComponent(callbackUrl)}` +
        `&code_challenge=${challenge}&code_challenge_method=S256`;
    } catch (err) {
      setOauth({ kind: "error", message: err instanceof Error ? err.message : "Could not start authorization" });
    }
  }

  // On return from the provider, exchange the ?code= for a real key (server-side).
  // The exchange is keyed off the URL ?code=, not props, so it runs once on mount;
  // `onAuthorized` is read latest (via useEffectEvent) without becoming a trigger.
  const runExchange = useEffectEvent(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    if (!code) return;
    const verifier = window.localStorage.getItem(VERIFIER_STORAGE_KEY);
    // Clean the URL right away so a refresh can't replay the exchange.
    window.history.replaceState({}, "", window.location.pathname);
    // All state updates happen inside this async boundary, so none is a
    // synchronous setState in the effect body.
    void (async () => {
      if (!verifier) {
        setOauth({ kind: "error", message: "Authorization session expired — please try again." });
        return;
      }
      setOauth({ kind: "exchanging" });
      try {
        const data = await apiSend(
          "POST",
          CONNECTION_OAUTH_OPENROUTER_API,
          { code, codeVerifier: verifier },
          OAuthExchangeSchema,
        );
        window.localStorage.removeItem(VERIFIER_STORAGE_KEY);
        if (!data.ok) {
          setOauth({ kind: "error", message: data.error ?? "Authorization failed" });
          return;
        }
        setOauth({ kind: "ok" });
        // Reflect the freshly-minted key (and let the caller flip to OpenRouter).
        let keys: KeyState | undefined;
        try {
          const ks = await apiGet(CONNECTION_KEY_API, ConnectionKeysSchema);
          keys = ks.keys;
        } catch {
          /* non-fatal: the badge just won't refresh until reload */
        }
        onAuthorized(keys);
      } catch {
        window.localStorage.removeItem(VERIFIER_STORAGE_KEY);
        setOauth({
          kind: "error",
          message: "Couldn't finish the authorization — check your connection and try again.",
        });
      }
    })();
  });

  useEffect(() => {
    runExchange();
  }, []);

  return { oauth, authorize };
}

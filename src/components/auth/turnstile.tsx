"use client";

import { useEffect, useRef } from "react";

/**
 * Cloudflare Turnstile widget. Pairs with the server-side `captcha` plugin in
 * lib/auth/auth.ts: the widget produces a token, the forms send it as the
 * `x-captcha-response` header, and Better Auth verifies it before signup /
 * sign-in / password-reset run.
 *
 * Disabled (renders nothing, `captchaEnabled` is false) when the site key is
 * unset, so local dev with no Turnstile config works exactly as before. The
 * server is the real gate — this widget is just how a human earns the token.
 */
const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim();
const SCRIPT_SRC =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/**
 * True when Turnstile should be enforced in this environment; forms use this to
 * require a token. Enforced in production only (and when a key exists). Local
 * dev never blocks even if the key is configured — set NEXT_PUBLIC_FORCE_CAPTCHA=1
 * to exercise the widget locally. Mirrors the server gate in lib/auth/auth.ts.
 */
export const captchaEnabled =
  Boolean(SITE_KEY) &&
  (process.env.NODE_ENV === "production" ||
    process.env.NEXT_PUBLIC_FORCE_CAPTCHA === "1");

declare global {
  interface Window {
    turnstile?: {
      render: (el: HTMLElement, opts: Record<string, unknown>) => string;
      remove: (id: string) => void;
    };
  }
}

let scriptPromise: Promise<void> | null = null;

function loadScript(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.turnstile) return Promise.resolve();
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${SCRIPT_SRC}"]`
    );
    if (existing) {
      existing.addEventListener("load", () => resolve());
      existing.addEventListener("error", () => reject(new Error("turnstile load failed")));
      return;
    }
    const s = document.createElement("script");
    s.src = SCRIPT_SRC;
    s.async = true;
    s.defer = true;
    s.addEventListener("load", () => resolve());
    s.addEventListener("error", () => reject(new Error("turnstile load failed")));
    document.head.appendChild(s);
  });
  return scriptPromise;
}

/**
 * @param onToken called with the solved token, or null when it expires / errors
 *   (so the parent can disable submit until a fresh token arrives).
 */
export function Turnstile({ onToken }: { onToken: (token: string | null) => void }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  // Keep the latest callback without making it an effect dependency, so the
  // widget mounts exactly once and isn't torn down on every parent re-render.
  // Updated in an effect (not during render) so render stays free of ref writes.
  const onTokenRef = useRef(onToken);
  useEffect(() => {
    onTokenRef.current = onToken;
  });

  useEffect(() => {
    if (!SITE_KEY) return;
    let cancelled = false;

    loadScript()
      .then(() => {
        if (cancelled || !containerRef.current || !window.turnstile) return;
        if (widgetIdRef.current !== null) return; // guard double-mount (StrictMode)
        widgetIdRef.current = window.turnstile.render(containerRef.current, {
          sitekey: SITE_KEY,
          theme: "auto",
          callback: (token: string) => onTokenRef.current(token),
          "expired-callback": () => onTokenRef.current(null),
          "error-callback": () => onTokenRef.current(null),
        });
      })
      .catch(() => {
        if (!cancelled) onTokenRef.current(null);
      });

    return () => {
      cancelled = true;
      if (widgetIdRef.current !== null && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          /* widget already gone */
        }
        widgetIdRef.current = null;
      }
    };
  }, []);

  if (!SITE_KEY) return null;
  return <div ref={containerRef} className="flex justify-center" />;
}

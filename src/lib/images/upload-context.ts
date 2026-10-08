// Who sent an upload, from where, through which door — the context the CSAM
// screen records on a match (docs/roadmap/engineering/csam-evidence-capture-
// and-preservation.md §5.1). Built once per request by the route, passed
// through `readValidatedImage` / `importCardFile`, read ONLY on a match:
// ordinary uploads never persist any of it.
//
// Pure (no DB, no auth import) so both doors and their tests can build one.

import { clientIp } from "@/lib/client-ip";
import type { UploadRoute } from "@/lib/images/upload-routes";

export { UPLOAD_ROUTES, type UploadRoute } from "@/lib/images/upload-routes";

export interface UploadContext {
  route: UploadRoute;
  /** The request's client IP per CHAR_TRUST_PROXY_HOPS (client-ip.ts). */
  ip: string | null;
  userAgent: string | null;
  /** The request headers — kept so the session id is resolved LAZILY, on a
   *  match only (one auth lookup per incident, zero per ordinary upload). */
  headers: Headers;
  /** As the client named the file / the server named the download. */
  filename: string | null;
  mime: string | null;
  /** Card import by URL: where the bytes were fetched from. */
  sourceUrl: string | null;
}

/** The context for one upload request. Doors fill `filename`/`mime`/`sourceUrl`. */
export function uploadContext(req: Request, route: UploadRoute): UploadContext {
  return {
    route,
    ip: clientIp(req),
    userAgent: req.headers.get("user-agent"),
    headers: req.headers,
    filename: null,
    mime: null,
    sourceUrl: null,
  };
}

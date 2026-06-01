import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@/lib/auth/auth";

export const runtime = "nodejs";

// All Better Auth endpoints (sign-up/in/out, session, admin) are served here.
export const { GET, POST } = toNextJsHandler(auth);

import { Request, Response, NextFunction } from "express";
import { decode, type JWT } from "next-auth/jwt";

const COOKIE_NAMES = [
  "authjs.session-token",
  "__Secure-authjs.session-token",
];

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const secret = process.env.AUTH_SECRET;
  if (!secret) {
    res.status(500).json({ detail: "Server auth is not configured (AUTH_SECRET missing)" });
    return;
  }

  let token: string | undefined;
  for (const name of COOKIE_NAMES) {
    if (req.cookies?.[name]) {
      token = req.cookies[name];
      break;
    }
  }
  if (!token) {
    res.status(401).json({ detail: "Missing session cookie" });
    return;
  }

  let payload: JWT | null;
  try {
    // The salt MUST match the cookie name. We hard-code the dev cookie name
    // here, which means decoding the prod __Secure- variant will fail. Address
    // before deploying to HTTPS — see authjs.dev/reference/nextjs/jwt#decode.
    payload = await decode({ token, secret, salt: COOKIE_NAMES[0] });
  } catch {
    res.status(401).json({ detail: "Invalid session" });
    return;
  }

  if (!payload?.sub) {
    res.status(401).json({ detail: "Session has no subject" });
    return;
  }

  res.locals.userId = payload.sub;
  res.locals.userEmail = (payload.email as string | undefined)?.toLowerCase() ?? "";
  next();
}

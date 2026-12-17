import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { canViewQararahReports } from "@/lib/qararah-report-access";
import { googleOauthConfigured, googleOauthRedirectUri, saveGoogleOauthConnection } from "@/lib/google-drive-oauth";

function safeEqual(left: string, right: string) {
  const a = Buffer.from(left); const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(request: NextRequest) {
  const resultUrl = new URL("/qararah365/sync", googleOauthRedirectUri(request.url));
  const finish = (result: string) => {
    resultUrl.searchParams.set("google", result);
    const response = NextResponse.redirect(resultUrl);
    response.cookies.set("qararah_google_oauth_state", "", { httpOnly: true, secure: resultUrl.protocol === "https:",
      sameSite: "lax", path: "/api/qararah365/google/callback", maxAge: 0 });
    response.headers.set("Cache-Control", "no-store");
    return response;
  };
  if (!await canViewQararahReports()) return finish("session");
  if (!googleOauthConfigured()) return finish("setup");
  const query = request.nextUrl.searchParams;
  if (query.has("error")) return finish("denied");
  const state = query.get("state") || "";
  const savedState = request.cookies.get("qararah_google_oauth_state")?.value || "";
  if (!state || !savedState || !safeEqual(state, savedState)) return finish("state");
  const code = query.get("code");
  if (!code) return finish("denied");
  try {
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: process.env.GOOGLE_DRIVE_OAUTH_CLIENT_ID!,
        client_secret: process.env.GOOGLE_DRIVE_OAUTH_CLIENT_SECRET!, redirect_uri: googleOauthRedirectUri(request.url),
        grant_type: "authorization_code" }),
      cache: "no-store", signal: AbortSignal.timeout(15000),
    });
    const token = await tokenResponse.json() as { access_token?: string; refresh_token?: string };
    if (!tokenResponse.ok || !token.access_token || !token.refresh_token) return finish("token");
    const aboutResponse = await fetch("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)", {
      headers: { authorization: `Bearer ${token.access_token}` }, cache: "no-store", signal: AbortSignal.timeout(15000),
    });
    const about = await aboutResponse.json() as { user?: { emailAddress?: string } };
    if (!aboutResponse.ok || !about.user?.emailAddress) return finish("account");
    if (about.user.emailAddress.toLowerCase() !== process.env.GOOGLE_DRIVE_ALLOWED_EMAIL!.toLowerCase()) return finish("wrong-account");
    await saveGoogleOauthConnection(token.refresh_token, about.user.emailAddress);
    return finish("connected");
  } catch { return finish("storage"); }
}

import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { canViewQararahReports } from "@/lib/qararah-report-access";
import { googleDriveScope, googleOauthConfigured, googleOauthRedirectUri } from "@/lib/google-drive-oauth";

export async function GET(request: Request) {
  if (!await canViewQararahReports()) return Response.json({ error: "غير مصرح." }, { status: 403 });
  if (!googleOauthConfigured()) return Response.json({ error: "أضف إعدادات Google OAuth على سيرفر HR أولاً." }, { status: 503 });
  const state = randomBytes(32).toString("base64url");
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: process.env.GOOGLE_DRIVE_OAUTH_CLIENT_ID!,
    redirect_uri: googleOauthRedirectUri(request.url), response_type: "code", scope: googleDriveScope,
    access_type: "offline", prompt: "consent", state,
  }).toString();
  const response = NextResponse.redirect(url);
  response.cookies.set("qararah_google_oauth_state", state, { httpOnly: true,
    secure: new URL(googleOauthRedirectUri(request.url)).protocol === "https:",
    sameSite: "lax", path: "/api/qararah365/google/callback", maxAge: 600 });
  response.headers.set("Cache-Control", "no-store");
  return response;
}

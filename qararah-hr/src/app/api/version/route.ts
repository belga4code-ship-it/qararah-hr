export async function GET() {
  return Response.json(
    { application: "qararah-hr", commit: process.env.QARARAH_BUILD_COMMIT ?? "unknown" },
    { headers: { "Cache-Control": "no-store" } },
  );
}

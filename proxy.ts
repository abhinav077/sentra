import { clerkMiddleware } from "@clerk/nextjs/server"

export default clerkMiddleware(async (auth, request) => {
  // Sign-in pages, public share links (/share, /api/share) and workflow
  // webhooks (/api/hooks) are open; those check their own secret token.
  const isPublicRoute =
    /^\/(sign-in|sign-up|share|api\/share|api\/hooks)(\/|$)/.test(
      request.nextUrl.pathname
    )

  if (!isPublicRoute) {
    await auth.protect()
  }
})

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
}

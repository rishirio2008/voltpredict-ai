/* ==========================================================================
   worker/index.js — serves the static site and hardens its responses.

   There is no payment API here on purpose. The app sends a UPI intent
   (upi://pay?pa=…&am=…) to the payee's own wallet, and no server — this one or
   any other — can see whether that transfer landed. Nothing in this project
   therefore claims a payment was verified; the bill copy stays marked as
   awaiting the payee's confirmation. (An earlier Razorpay verification API
   lived here but the site no longer routes payments through a gateway, so the
   unused endpoints were removed rather than left reachable.)
   ========================================================================== */

const SECURITY_HEADERS = {
  "Content-Security-Policy": [
    "default-src 'self'",
    /* the platform injects its own analytics beacon; nothing else is allowed */
    "script-src 'self' https://static.cloudflareinsights.com https://cdn.jsdelivr.net",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self' https://cloudflareinsights.com https://*.supabase.co",
    "media-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'"
  ].join("; "),
  "X-Content-Type-Options": "nosniff",
  "Strict-Transport-Security": "max-age=31536000",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), usb=(), payment=()"
};

export default {
  async fetch(request, env) {
    const response = await env.ASSETS.fetch(request);
    const headers = new Headers(response.headers);

    for (const name of Object.keys(SECURITY_HEADERS)) {
      if (!headers.has(name)) headers.set(name, SECURITY_HEADERS[name]);
    }

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers
    });
  }
};

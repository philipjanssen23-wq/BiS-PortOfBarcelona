// Password gate for the whole site (Vercel Routing Middleware, runs before every page is served).
// The password is the environment variable SITE_PASSWORD in the Vercel project settings.
// If SITE_PASSWORD is not set, nobody can log in (the site stays closed, never open by accident).

export const config = {
  // everything except logos and icons, which the login page itself needs
  matcher: ["/((?!assets/|favicon).*)"],
};

const COOKIE = "pb_auth";
const DAYS = 30;

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}
const tokenFor = pw => sha256(`portbcn-shorepower-v1:${pw}`);

function getCookie(req, name) {
  const raw = req.headers.get("cookie") || "";
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}
function sameText(a, b) {          // compare without leaking timing
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
function safeNext(v) {             // only allow paths on this site
  return v && v.startsWith("/") && !v.startsWith("//") && !v.startsWith("/login") ? v : "/";
}
const go = (url, cookie) => new Response(null, {
  status: 303,
  headers: { Location: url, ...(cookie ? { "Set-Cookie": cookie } : {}), "Cache-Control": "no-store" },
});
const pass = () => new Response(null, { headers: { "x-middleware-next": "1" } });   // continue to the page

export default async function middleware(req) {
  const url = new URL(req.url);
  const path = url.pathname;
  const pw = process.env.SITE_PASSWORD || "";
  const valid = pw ? await tokenFor(pw) : null;
  const authed = !!valid && sameText(getCookie(req, COOKIE) || "", valid);
  const secure = url.protocol === "https:" ? "; Secure" : "";

  if (path === "/logout") return go("/login", `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`);

  if (path === "/login" || path === "/login.html") {
    const next = safeNext(url.searchParams.get("next"));
    if (req.method === "POST") {
      const form = await req.formData().catch(() => null);
      const given = String(form?.get("password") || "");
      const nextP = safeNext(String(form?.get("next") || "/"));
      if (valid && sameText(await tokenFor(given), valid)) {
        return go(nextP, `${COOKIE}=${valid}; Path=/; Max-Age=${DAYS * 86400}; HttpOnly; SameSite=Lax${secure}`);
      }
      await new Promise(r => setTimeout(r, 600));   // slow down guessing
      return go(`/login?err=${pw ? 1 : 2}&next=${encodeURIComponent(nextP)}`);
    }
    if (authed) return go(next);
    return pass();
  }

  if (authed) return pass();
  return go(`/login?next=${encodeURIComponent(path + url.search)}`);
}

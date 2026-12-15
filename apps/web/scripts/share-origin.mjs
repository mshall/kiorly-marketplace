/**
 * Absolute origin baked into SPA share tags (__KX_SITE_URL__ → og:url / canonical / og:image).
 * Prefer VITE_SITE_URL (registry / deploy); else KX_ENV=test → https://test.kiorly.com; else https://kiorly.com.
 */
export function shareOrigin(env = process.env) {
  const fromEnv = typeof env.VITE_SITE_URL === "string" ? env.VITE_SITE_URL.trim() : "";
  if (fromEnv) return fromEnv.replace(/\/+$/, "");
  const kx = (typeof env.KX_ENV === "string" ? env.KX_ENV : "").trim().toLowerCase();
  if (kx === "test") return "https://test.kiorly.com";
  return "https://kiorly.com";
}

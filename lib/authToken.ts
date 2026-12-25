/**
 * Fallback session storage for mobile browsers that block the cross-site
 * SameSite=None cookie the backend sets (iOS Safari's "Prevent Cross-Site
 * Tracking" — on by default — and many in-app browsers drop third-party
 * cookies even when SameSite=None; Secure; Partitioned is set).
 *
 * Every login/register/google auth response from the backend includes the
 * session `token` in its JSON body (see backend's getTokenFromRequest, which
 * accepts Authorization: Bearer alongside cookies). We persist it to
 * localStorage (primary, survives reloads), mirror to sessionStorage, and keep
 * an in-memory fallback so restricted WebViews / strict private-browsing modes
 * where storage throws still remain authenticated during the active session.
 */
const STORAGE_KEY = "rolichat_session_token";
let memoryToken: string | null = null;

export function getAuthToken(): string | null {
  if (typeof window === "undefined") return memoryToken;
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored) {
      memoryToken = stored;
      return stored;
    }
  } catch {
    // Storage blocked (e.g. strict Safari Private / WebView) — fall through.
  }
  try {
    const sessionStored = window.sessionStorage.getItem(STORAGE_KEY);
    if (sessionStored) {
      memoryToken = sessionStored;
      return sessionStored;
    }
  } catch {
    // Fall through to in-memory token.
  }
  return memoryToken;
}

export function setAuthToken(token: string | null | undefined) {
  const clean = typeof token === "string" && token.trim() ? token.trim() : null;
  memoryToken = clean;
  if (typeof window === "undefined") return;
  try {
    if (clean) window.localStorage.setItem(STORAGE_KEY, clean);
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore — sessionStorage and in-memory fallback remain active.
  }
  try {
    if (clean) window.sessionStorage.setItem(STORAGE_KEY, clean);
    else window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore — in-memory fallback remains active.
  }
}

export function clearAuthToken() {
  setAuthToken(null);
}

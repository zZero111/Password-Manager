import { parse } from "tldts";

// Which saved websites belong to which page. Matching is by registrable domain
// (eTLD+1, from the Public Suffix List, private suffixes included), so a Login
// for example.com fills on login.example.com but never on example.com.evil.net,
// examp1e.com or another user's github.io site.

export interface Site {
  /** null when the saved website had no scheme: it matches http and https. */
  scheme: "http" | "https" | null;
  host: string;
  port: string;
  /** Registrable domain, or null for IP addresses, localhost and bare suffixes. */
  domain: string | null;
}

function toSite(url: URL, schemeless: boolean): Site | null {
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return null;
  const parsed = parse(host, { allowPrivateDomains: true });
  const domain = parsed.isIp ? null : parsed.domain;
  return {
    scheme: schemeless ? null : url.protocol === "https:" ? "https" : "http",
    host,
    port: url.port,
    domain: domain || null,
  };
}

/** The site of a page the browser is showing; null for anything but http(s). */
export function pageSite(pageUrl: string): Site | null {
  try {
    return toSite(new URL(pageUrl), false);
  } catch {
    return null;
  }
}

/** The site of a website saved on a Login ("example.com" or a full URL). */
export function savedSite(uri: string): Site | null {
  const trimmed = uri.trim();
  if (!trimmed) return null;
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
  try {
    return toSite(new URL(hasScheme ? trimmed : `https://${trimmed}`), !hasScheme);
  } catch {
    return null;
  }
}

/** Short label for a page's site, e.g. "example.com". */
export function siteLabel(site: Site): string {
  return site.domain ?? site.host;
}

/** Does a saved website belong to the page? */
export function uriMatchesPage(uri: string, pageUrl: string): boolean {
  const page = pageSite(pageUrl);
  const saved = savedSite(uri);
  if (!page || !saved) return false;
  // Never send a password saved for https to a plain-http page.
  if (saved.scheme === "https" && page.scheme === "http") return false;
  if (page.domain && saved.domain) return page.domain === saved.domain;
  // IP addresses, localhost, intranet names: the exact host and port.
  if (page.domain || saved.domain) return false;
  // (URL leaves default ports empty, so http://host matches https://host.)
  return page.host === saved.host && page.port === saved.port;
}

/** Does any of a Login's websites belong to the page? */
export function itemMatchesPage(uris: readonly string[], pageUrl: string | undefined): boolean {
  if (!pageUrl) return false;
  return uris.some((u) => uriMatchesPage(u, pageUrl));
}

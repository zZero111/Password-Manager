import { describe, expect, it } from "vitest";
import { itemMatchesPage, pageSite, savedSite, uriMatchesPage } from "../src/background/match";

describe("uriMatchesPage", () => {
  const yes: [string, string][] = [
    ["https://example.com", "https://example.com/login"],
    ["example.com", "https://example.com/"],
    ["example.com", "http://example.com/"], // no scheme saved: either
    ["https://example.com/login", "https://accounts.example.com/signin?x=1"],
    ["https://login.example.com", "https://www.example.com"],
    ["https://Example.COM", "https://example.com."],
    ["https://example.co.uk", "https://shop.example.co.uk"],
    ["http://example.com", "https://example.com"], // upgrade is fine
    ["https://example.com:8443", "https://example.com"], // ports don't matter for domains
    ["https://alice.github.io", "https://alice.github.io/app"],
    ["http://localhost:8080", "http://localhost:8080/login"],
    ["localhost:3000", "http://localhost:3000/"],
    ["http://192.168.1.10", "http://192.168.1.10/admin"],
    ["https://[::1]:8443", "https://[::1]:8443/"],
    ["https://wyse.tail22e8c6.ts.net", "https://wyse.tail22e8c6.ts.net/"],
  ];
  it.each(yes)("%s fills on %s", (uri, page) => {
    expect(uriMatchesPage(uri, page)).toBe(true);
  });

  const no: [string, string][] = [
    // lookalikes
    ["https://example.com", "https://example.com.evil.net/login"],
    ["https://example.com", "https://evil-example.com"],
    ["https://example.com", "https://examp1e.com"],
    ["https://example.com", "https://example.co"],
    ["https://example.com", "https://xn--exmple-cua.com"], // punycode homograph
    ["https://paypal.com", "https://paypal.com-secure.io"],
    // different registrable domains under a public suffix
    ["https://example.co.uk", "https://other.co.uk"],
    ["https://alice.github.io", "https://mallory.github.io"],
    ["https://myapp.herokuapp.com", "https://evil.herokuapp.com"],
    // downgrade: never send an https password to plain http
    ["https://example.com", "http://example.com"],
    // hosts without a registrable domain need the exact host and port
    ["http://localhost:8080", "http://localhost:3000"],
    ["http://192.168.1.10", "http://192.168.1.11"],
    ["http://10.0.0.1", "http://10.0.0.1.example.com"],
    ["http://intranet", "http://intranet.example.com"],
    // not web pages
    ["https://example.com", "chrome://settings"],
    ["https://example.com", "about:blank"],
    ["https://example.com", "file:///C:/example.com/login.html"],
    ["https://example.com", "moz-extension://abc/popup.html"],
    ["https://example.com", "data:text/html,example.com"],
    ["https://example.com", "javascript:alert(1)"],
    // saved websites that aren't web addresses
    ["", "https://example.com"],
    ["   ", "https://example.com"],
    ["androidapp://com.example", "https://example.com"],
    ["ftp://example.com", "https://example.com"],
    ["not a url at all", "https://example.com"],
    // a public suffix on its own is not a site
    ["https://github.io", "https://alice.github.io"],
    ["https://co.uk", "https://example.co.uk"],
  ];
  it.each(no)("%s does not fill on %s", (uri, page) => {
    expect(uriMatchesPage(uri, page)).toBe(false);
  });
});

describe("itemMatchesPage", () => {
  it("matches when any website matches", () => {
    expect(itemMatchesPage(["https://a.com", "https://b.com"], "https://www.b.com")).toBe(true);
  });
  it("is false without websites or without a page", () => {
    expect(itemMatchesPage([], "https://a.com")).toBe(false);
    expect(itemMatchesPage(["https://a.com"], undefined)).toBe(false);
  });
});

describe("site parsing", () => {
  it("uses the registrable domain, private suffixes included", () => {
    expect(pageSite("https://a.b.example.co.uk/x")?.domain).toBe("example.co.uk");
    expect(pageSite("https://alice.github.io/")?.domain).toBe("alice.github.io");
    expect(pageSite("http://127.0.0.1:8080/")?.domain).toBeNull();
  });
  it("treats a saved website without a scheme as either", () => {
    expect(savedSite("example.com")?.scheme).toBeNull();
    expect(savedSite("http://example.com")?.scheme).toBe("http");
  });
});

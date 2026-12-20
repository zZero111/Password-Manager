# Security design

Keyhold is **zero-knowledge**: the sync server, and anyone who compromises it, cannot read your vault. Encryption and
decryption happen only on your devices, in `packages/core`.

## Keys

```
master password ──Argon2id(salt, m=64 MiB, t=3, p=4)──▶ master key        (never stored, never sent)
     master key ──HKDF-SHA256 "pm-enc-v1"────────────▶ key-encryption key (KEK)
     master key ──HKDF-SHA256 "pm-auth-v1"───────────▶ auth key           (sent to log in)
     vault key  = 32 random bytes, encrypted with the KEK ─▶ "protected key" (stored on server + devices)
     each item  = AES-256-GCM(vault key, JSON, AAD = "pm-item:<id>")
```

- The **salt** is 16 random bytes per account. The password is Unicode-normalised (NFKC) first.
- The **auth key** is a separate HKDF output, so knowing it reveals nothing about the KEK. The server stores only
  `scrypt(auth key)`, so a stolen database can't be replayed to log in.
- **Every item** is encrypted separately with a fresh 96-bit IV. The item id is bound in as additional authenticated
  data, so a malicious server can't swap ciphertexts between items without detection (the app shows them as
  “couldn't be decrypted”).
- **Changing the master password** re-encrypts only the vault key under a new KEK with a new salt; items are untouched.
  Every other device is signed out and must sign in with the new password.

## What the server sees

| Stored on server                         | Sensitive?                                           |
| ---------------------------------------- | ---------------------------------------------------- |
| Email, salt, KDF parameters              | Not secret                                           |
| scrypt hash of the auth key              | Can't be used to log in or decrypt                   |
| Protected (encrypted) vault key          | Useless without the master password                  |
| Encrypted items + revision numbers       | Reveals the **number** of items and roughly their size, and when they change |
| Device names, last-seen times            | Metadata                                             |

The server **cannot** see item names, usernames, passwords, URLs, notes or folder names.

## Protections against a malicious server

- **KDF downgrade**: KDF parameters come from the server at login. The client refuses anything below Argon2id
  m=19 MiB, t=2 (OWASP minimum), so a server can't make your password cheap to crack.
- **Account enumeration**: `prelogin` returns a deterministic fake salt for unknown emails.
- **Tampering**: AES-GCM authentication and per-item AAD detect modified or swapped ciphertexts.
- **Rollback**: a server *can* withhold recent changes or serve an older copy of an item. Keyhold does not currently
  detect this (Bitwarden doesn't either).

## On the device

- The vault key exists only in memory while unlocked, as a non-extractable WebCrypto key. Locking discards it.
- The on-disk copy (IndexedDB in the app's private storage) is the same ciphertext the server holds, plus the login
  token. Unlocking works offline by decrypting the stored protected key.
- Auto-lock after inactivity (default 15 min), optional lock when backgrounded, clipboard cleared 30 s after copying.
- The Tauri shell has a strict CSP (no remote scripts; WASM allowed for Argon2) and only the clipboard, save-dialog and
  write-file permissions.

## Browser extension

- Decrypted data exists only in the extension's background context (Chromium service worker / Firefox background
  page), never in extension storage. The background stores the same thing the app does: encrypted vault + token,
  in the extension origin's IndexedDB (not readable by content scripts).
- It locks after the chosen inactivity time, when the screen locks, and whenever the browser suspends the
  background (its memory is discarded). The person may choose "Lock only when the browser closes", which turns
  off the timer and the screen-lock lock; the key still never leaves memory, so a browser restart always locks.
- Permissions: `activeTab` + `scripting` (a page is touched only after the person clicks the toolbar button), and
  the server's origin requested at sign-in as an optional host permission.
- Fill happens only on click, only for Logins whose website has the page's registrable domain (Public Suffix
  List, private suffixes included), never from an `https://` Login into an `http://` page, and the page's origin
  is re-checked inside the frame right before filling. Only the extension's own popup may ask the background for
  secrets.
- The same optional setting offers to save submitted logins. On a trusted submit, button click or Enter, the
  content script sends the form's username and password to the background, which keeps them in memory only: one
  per tab, for at most 5 minutes, dropped on lock and when the tab closes. The "Save?" box (`save/save.html`)
  is another extension page in a closed shadow root with a one-time token tied to the tab; it gets the site and
  username, never the password. Saving takes a trusted click, records the origin the browser reported at
  submission, and updates only a Login matching that site and username. Nothing is captured on the Keyhold
  Server's own origin (the Master password) or while signed out.
- Optional suggestion boxes in login fields, off by default. Turning them on requests `https://*/*` and
  `http://*/*` and registers a content script (top frame only); turning them off unregisters it and removes
  that permission. The content script may only ask "should a box open here?"; the background answers from the
  sender tab's URL as the browser reports it, and returns a one-time token tied to that tab. The box is an
  extension page (`menu/menu.html`, web-accessible) in an iframe inside a closed shadow root. It lists names and
  usernames only, for Logins matching the page's site. Fill needs a trusted click in the box; the background
  re-checks the Login against the tab URL and sends credentials only to that tab's top frame, where the content
  script fills only if the token is current, the origin still matches, and the box has been on screen ≥400 ms,
  fully opaque, unfiltered, unclipped and topmost at several points (`elementFromPoint`). Sign-up
  (`new-password`) and `one-time-code` fields are skipped.

## Server hardening

- Bearer-token auth (no cookies, so no CSRF). Tokens are 256-bit random values stored as SHA-256 hashes; each device
  has its own and can be revoked from any other device.
- Login rate limit: 10 failures per IP+email per 15 minutes. Unknown emails take the same time as wrong passwords.
- Strict JSON-schema validation; item data must look like ciphertext (`1.<iv>.<ct>`) and is size-limited.
- Sign-ups can be closed (`SIGNUPS=closed`). Run it behind HTTPS (the provided Caddy setup does this).

## Recovery

There is **no password reset**. If you forget your master password, the vault cannot be decrypted by anyone. Keep an
offline export (Settings → Export) somewhere safe if that worries you, and use a memorable passphrase.

## Reporting

This is a personal project and has not had an external audit. Open an issue for anything you find.

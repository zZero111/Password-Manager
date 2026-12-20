# Keyhold browser extension

Fill and copy logins from your Keyhold vault in **Firefox** and in **Chromium browsers** (Brave, Vivaldi,
Chrome, Edge). It signs in to your own Keyhold server, like the desktop app, and uses the same encryption code
(`@pm/core`).

What it does:

- **Sign in** with your server address, email and master password; **unlock** and **lock**.
- **Search** your logins; **copy** the username, password or verification (TOTP) code, or **show** the username
  or password in the popup (a shown password hides itself again after 30 seconds).
- **Fill** the login form on the page you're on, but only when you click **Fill**, and only for logins saved
  for that website. Keyhold never fills anything by itself.
- **Suggestions in login fields** (optional, off until you turn it on): click a username, email or password
  field and a small Keyhold box appears under it with your logins for that site. Click one to fill it. If
  Keyhold is locked, the box offers to unlock.

- **Offer to save** (same switch): after you create an account, sign in or change a password on a website, a
  Keyhold box in the corner offers to save the login, or to update the password of one you already have. The
  old password stays in the item's history. Nothing is saved until you click.

### Turning on suggestions and saving

Open the Keyhold popup, unlock, and tick **Suggest and save logins on websites** at the bottom. The
browser asks whether Keyhold may access your data on all websites; click **Allow**. That access is needed
because the box has to appear on every site you log in to. Reload pages that were already open.

Untick it to turn both off again; Keyhold then gives that access back.

Cards and secure notes aren't shown, and you can't edit items here. Use the app for that.

## Build

From the repository root (Node 22+, pnpm 10):

```bash
pnpm install
pnpm --filter @pm/extension build
```

This creates two folders, both from the same code:

| Folder                          | For                                          |
| ------------------------------- | -------------------------------------------- |
| `apps/extension/dist/chromium`  | Brave, Vivaldi, Chrome, Edge                 |
| `apps/extension/dist/firefox`   | Firefox 128 or newer                         |

## Install in Brave or Vivaldi (or Chrome/Edge)

1. Open the extensions page: type `brave://extensions` (Brave), `vivaldi://extensions` (Vivaldi) or
   `chrome://extensions` (Chrome) in the address bar.
2. Turn on **Developer mode** (a switch at the top right).
3. Click **Load unpacked** and choose the folder `apps/extension/dist/chromium`.
4. Pin Keyhold to the toolbar: click the puzzle-piece icon, then the pin next to Keyhold.
5. Click the Keyhold button, enter your server address (for example `https://wyse.tail22e8c6.ts.net`), your email
   and master password, and click **Sign in**. The browser asks once whether Keyhold may connect to that
   server. Click **Allow**.

The browser keeps the extension installed after restarts. After you rebuild, click the reload arrow on
Keyhold's card on the extensions page.

## Install in Firefox

### For trying it out (temporary)

1. Type `about:debugging#/runtime/this-firefox` in the address bar.
2. Click **Load Temporary Add-on…** and choose the file `apps/extension/dist/firefox/manifest.json`.
3. Click the Keyhold button in the toolbar (or in the puzzle-piece menu) and sign in as above.

Firefox removes temporary add-ons when it closes, so you'd repeat this every time you start Firefox.

### For keeping it (signed)

Normal Firefox only keeps add-ons that Mozilla has signed. Signing is free, and it can be **unlisted**: Mozilla
signs the file but doesn't publish it, so nobody else can find it.

1. Create a free account at [addons.mozilla.org](https://addons.mozilla.org) and open the
   [Developer Hub](https://addons.mozilla.org/developers/).
2. Zip the **contents** of `apps/extension/dist/firefox`, not the folder itself, so `manifest.json` is at the top
   of the zip. Or run `npx web-ext build --source-dir apps/extension/dist/firefox`, which makes the zip for you.
3. In the Developer Hub choose **Submit a New Add-on**, then **On your own** (unlisted), and upload the zip.
4. Because the files are bundled and minified, Mozilla asks for the source code: upload a zip of this repository
   and note that it is built with `pnpm install && pnpm --filter @pm/extension build`.
5. Mozilla runs automatic checks. Unlisted add-ons are often signed within minutes. Then download the signed `.xpi` file, open it in
   Firefox and click **Add**.

For a new version: raise `version` in `apps/extension/package.json`, build again and upload the new zip under
the same add-on. The add-on id (`keyhold-extension@zzero111`, set in `scripts/build.mjs`) must stay the same.

## How it keeps your vault safe

- **Decrypted data stays in memory**: in the extension's background (a service worker in Chromium browsers, a
  background page in Firefox). Nothing decrypted is ever written to disk or to extension storage.
- **What is stored** is the same as the desktop app stores: the encrypted vault and the login token, in the
  extension's own IndexedDB. Web pages and content scripts can't read it.
- **It locks itself**: after the auto-lock time you choose in the popup (1–60 minutes, default 15) without use,
  when your computer's screen is locked, and whenever the browser shuts down Keyhold's background.
  Choose **Lock only when the browser closes** to stop the timer and the screen-lock lock: you then type the
  master password once per browser session. Anyone using your unlocked computer can open the vault meanwhile.
  It never stays unlocked across a browser restart, because that would mean saving the key on disk. When unlocked
  it keeps the background awake so the auto-lock time decides, but if the browser stops it anyway the vault is
  simply locked.
- **Few permissions**: Keyhold can only touch a page after you click its button on that page (`activeTab`), and
  it asks for access to your server's address only, when you sign in. Access to all websites is asked for only
  if you turn on suggesting and saving logins.
- **No fills on lookalike sites**: a login fills only on its own site, matched by registrable domain using the
  Public Suffix List. A login for `example.com` fills on `login.example.com`, but not on `example.com.evil.net`,
  `examp1e.com` or someone else's `github.io` site. A login saved with `https://` never fills on a plain
  `http://` page. Just before filling, the page's address is checked again, and frames from other sites
  inside the page are skipped.
- **Only the popup can ask the background for passwords.** Web pages and scripts injected into pages can't.
- **Suggestion boxes can't be read or faked by the page.** The box is a Keyhold page inside a sealed frame, so
  the website can't see the list or click it for you. It shows names and usernames only. A password goes to the
  page only after you click a login, only for that site, and only if the box was fully visible and on top for a
  moment (a page can't hide it, or slide it under your mouse, to trick a click). Sign-up and 2FA code fields
  don't get a box.

Limits to know about:

- Copied passwords stay on the clipboard. The extension can't clear the clipboard after the popup closes, so
  prefer **Fill**.
- Login forms inside a frame from another website (some banks do this) aren't filled. Copy the password
  instead.
- The offer to save appears once no password field is left on the page. Sites that keep showing one after you
  sign up don't trigger it, and neither do sign-up forms inside a frame. If Keyhold is locked, it asks only
  after a sign-up or password change, because it can't tell which logins you already have.
- "Not now" is remembered for that site and username until the browser closes or stops the extension.
- Suggestion boxes appear in the page itself, not inside frames, so logins inside a frame (even from the same
  site) don't get one. Use **Fill** in the popup there.
- A new sign-in from the extension shows up as its own device in the app (“Keyhold extension (Firefox)” etc.).

## Development

```bash
pnpm --filter @pm/extension test        # URL matching, auto-lock, lock/unlock against a real server
pnpm --filter @pm/extension typecheck
pnpm dev:server                         # local server on http://localhost:8080 to sign in against
```

The popup (`src/popup`) only displays things; everything else happens in `src/background`. The manifest for
each browser is generated in `scripts/build.mjs`.

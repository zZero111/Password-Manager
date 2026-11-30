# Keyhold on a home server over Tailscale (no domain, no open ports)

`setup_wyse.sh` runs the Keyhold server on a small Debian box (written for a Dell Wyse 3040) as a
systemd service, and makes it reachable **only from your own Tailscale devices**. Nothing is
forwarded on the router and the home network can't reach it without Tailscale. It's an alternative
to the Docker + Caddy setup in `deploy/`, which needs a public domain and open ports 80/443.

## Install or update

On the server (it must already be signed in to Tailscale):

```bash
sudo apt-get install -y git
git clone https://github.com/zZero111/Password-Manager.git ~/Password-Manager
sudo bash ~/Password-Manager/deploy/wyse/setup_wyse.sh
```

To update later: `cd ~/Password-Manager && git pull && sudo bash deploy/wyse/setup_wyse.sh`.

After creating your account in the app, close sign-ups:

```bash
sudo bash ~/Password-Manager/deploy/wyse/setup_wyse.sh --close-signups
```

## How it is set up

| What            | Where                                                                        |
| --------------- | ---------------------------------------------------------------------------- |
| Server          | `keyhold.service`, Node 22 in `/opt/keyhold/node`, listening on `127.0.0.1:8742` |
| Settings        | `/etc/keyhold/keyhold.env` (then `sudo systemctl restart keyhold`)           |
| Vault database  | `/var/lib/keyhold/vault.db` (folder readable only by the `keyhold` user)     |
| HTTPS address   | `https://<machine>.<tailnet>.ts.net` via `tailscale serve` (use this in the apps) |
| HTTP address    | `http://<machine>.<tailnet>.ts.net:8743` (by name, not IP) via `tailscale serve` (PC only; Tailscale encrypts it) |
| Backups         | nightly `keyhold-backup.timer`: 7 in `/var/backups/keyhold`, 90 in `/srv/media/Backups/Keyhold` |

The HTTPS address needs **MagicDNS** and **HTTPS Certificates** switched on in the Tailscale admin
console (DNS page). Phones need it: Android refuses plain-HTTP servers. Turning on HTTPS
certificates puts the machine's `*.ts.net` name in public certificate-transparency logs; that
reveals the name only, and the server still can't be reached from outside your tailnet.

Logs: `journalctl -u keyhold -f`. Make a backup now: `sudo systemctl start keyhold-backup`.

Backups contain only encrypted vault data, but anyone holding one could try to guess your master
password offline, so keep them private and use a long master password.

## Restore a backup

```bash
sudo systemctl stop keyhold
sudo cp /srv/media/Backups/Keyhold/keyhold-YYYYMMDD-HHMMSS.db /var/lib/keyhold/vault.db
sudo rm -f /var/lib/keyhold/vault.db-wal /var/lib/keyhold/vault.db-shm
sudo chown keyhold:keyhold /var/lib/keyhold/vault.db && sudo chmod 600 /var/lib/keyhold/vault.db
sudo systemctl start keyhold
```

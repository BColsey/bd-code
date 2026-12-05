# Encrypted remote control

Controlling BD Code from another device sends your prompts, files and agent output over the
network. Two optional settings protect that traffic. Both are off by default, so nothing changes
until you turn them on. Web, desktop and the phone apps all keep the host's key from a pairing
link and encrypt with it.

Both live in **Settings → Sharing & access**, in the section for the machine you are hosting from.

## Private transports only

Refuses remote connections that do not arrive over this machine, Tailscale or SSH. Public
addresses, through a reverse proxy or relay, and plain LAN addresses get a "not allowed" answer.
The server judges a proxied connection by the client address the proxy forwards, never by the
loopback connection the proxy itself makes, so a spoofed `X-Forwarded-For` gets a caller nowhere
(see [Behind a reverse proxy](./remote-access.md#behind-a-reverse-proxy)). Turn it on and off
from the same switch. A connection that is already open stays open.

## End-to-end encryption

Encrypts the session itself, so a tunnel or an untrusted network only sees opaque data. The
client also checks the host's identity, so someone in the middle cannot pose as your host.

### Turn it on

![The End-to-end encryption switch in Settings → Sharing & access](../../pics/e2ee-sharing-access.png)

1. On the host, open **Settings → Sharing & access** and switch on **End-to-end encryption**.
   The row shows the host's fingerprint, for example `AB12-CD34-EF56-7890`.
2. Still on the host, press **Create link** and pair each device from that link (or its QR code).
   Links made while the setting is on carry the host's key, and the device saves it.
3. Connect as usual. A device that saved the key encrypts the whole session and refuses a host
   that presents a different key.

On a phone, the machine's row shows **E2EE** once connected, and its details show the key's
fingerprint. **Add environment** says **Not encrypted** when you type an address and code by
hand; scan a link from the machine to encrypt.

### Good to know

- **Devices have to pair again.** Devices paired before you turned it on stay unencrypted.
  They keep working because the setting only asks for encryption, it does not demand it.
- **Every link the machine makes carries the key** while the setting is on: Create link, the
  QR code and app link in **Settings → Sharing & access**, `bdcode pair` (with or without
  `--tailscale` and `--public-url`) and the URL `bdcode serve` prints. An address and code
  typed by hand carry none.
- **A saved machine never goes back to plain.** Adding a route to a machine that has a key, or
  pairing the same address again by hand, keeps that key. A link's own key wins when it carries
  one, which is how a rotated key is accepted.
- **It cannot fail open.** A device with a saved key either encrypts or does not connect. A host
  that presents another key is refused with a message naming both keys, and is not retried.
  Re-pair only if you expected that, for example after reinstalling the host.
- **Turning it off.** Flip the same switch. Devices that saved the key stop connecting until
  you pair them again, and the app warns you about this.
- **Require it.** To also refuse devices that do not encrypt, set `"e2eeMode": "require"` in the
  host's `settings.json`. A device paired without the key cannot connect then; pair it again
  from a link.
- **New key.** Stop the host, delete the `e2ee-identity-seed-v1` secret, start it again and
  re-pair every device.
- **Not covered.** Only the live session is encrypted. File and image uploads and downloads
  rely on the connection itself, so use **Private transports only** with it if they matter.

## Which one do I want?

| Situation                                                  | Use                                                                |
| ---------------------------------------------------------- | ------------------------------------------------------------------ |
| Only your own devices over Tailscale or SSH                | **Private transports only** is enough.                             |
| Reaching the host through a tunnel or an untrusted network | **End-to-end encryption**, paired from a fresh link.               |
| Both                                                       | Turn both on. Tunnels are then refused, and the rest is encrypted. |

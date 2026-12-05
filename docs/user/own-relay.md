# Your own relay

A relay lets a phone or browser reach BD Code on mobile data, with no VPN on the phone, and
gives outside agents a public `https` address for the machine. It is a small server you rent and
run yourself: it forwards each connection, encrypted, to your machine over a tunnel that the
machine opens to it. Nothing else runs on it and no account is involved.

Tailscale on the phone is the other way to do this and needs no server. The relay adds access
from devices without Tailscale, and the public address for [outside agents](./outside-agents.md).
If the relay is down, the LAN and Tailscale routes keep working.

## What the relay can and cannot see

- **It cannot read anything you send.** The relay never decrypts the connection: prompts, files,
  pairing codes and sign-in tokens pass through it as opaque bytes. It holds no certificate and
  no key, and it cannot pose as your machine.
- **It can see the connection's outside.** Your device's IP address, which machine name you ask
  for, when, and how many bytes went each way. It can cut a connection off or refuse to forward
  one. It is a machine you run, so this is you.
- **The machine name is public.** The certificate the machine gets is logged in public
  Certificate Transparency logs, for good. Pick a name that says nothing about you or the machine,
  for example a colour or a number.
- **The tunnel is one-way and narrow.** Each machine's key may open exactly one port on the relay,
  on the relay's own loopback, and nothing else: no shell, no other forwarding.

## What you need

- **A VPS** with a public IPv4 address and SSH access, running nginx and OpenSSH 7.8 or later.
  Debian and Ubuntu's `nginx` package carries the stream module the relay needs (if `nginx -t`
  says `stream` is unknown, install `libnginx-mod-stream`); on another system `nginx -V` must
  list `--with-stream` and `--with-stream_ssl_preread_module`.
- **A domain** you control, with access to its DNS records. Each machine gets a name under it,
  such as `studio.example.invalid`, with an address (A) record pointing at the VPS.
- **On the machine:** Caddy 2.7 or later, the OpenSSH client, and systemd (Linux). The BD Code
  server must answer on the machine's own loopback over plain HTTP, which is the default of
  `bdcode serve` and of the desktop app. `--mtls` does not work behind the relay. The server
  needs no setting for the relay, with one exception: if you start it with
  `BDCODE_TRUSTED_PROXIES`, keep this machine's own loopback address in it, as the default does.
  Without that, the server takes the relay's traffic for traffic from this machine, and
  **Private transports only** would not protect it.
- **On the VPS:** port 443 open to the internet. Port 80 is not used. The machine must be able to
  reach the VPS's SSH port. The machine needs no new open port: the tunnel dials out.

## Set it up

The steps use `studio.example.invalid` for the machine's name and `relay.example.invalid` for
the relay's. The BD Code server on the machine is on port 3773 and the tunnel listens on the
relay's port 20001.

### 1. DNS

Add an address record for each machine: `studio.example.invalid` → the VPS's address. Check it
answers from outside before you go on, since the certificate is issued over that name.

### 2. On the VPS: an account per machine

```sh
sudo adduser --disabled-password --gecos '' bdrelay-studio
```

The account never logs in with a password. The kit restricts it to its one tunnel port below.

### 3. On the machine: a key per machine

```sh
ssh-keygen -t ed25519 -N '' -f ~/.ssh/bdcode-relay-studio -C bdcode-relay-studio
```

The key has no passphrase, because the tunnel runs as a service. It never leaves the machine;
only `~/.ssh/bdcode-relay-studio.pub` is copied to the relay.

### 4. Render the kit

In a checkout of the BD Code repository, with Node 24 or later, write the answers to
`relay.json`:

```json
{
  "relay": { "host": "relay.example.invalid", "domain": "example.invalid" },
  "environments": [
    {
      "name": "studio",
      "port": 20001,
      "publicKey": "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5... the text of the .pub file"
    }
  ]
}
```

`host` is the VPS as the machine reaches it, by name or address, and `domain` is what the
machine names sit under. Each environment has a `name`, the `port` its tunnel uses on the VPS,
and the text of its `.pub` file. `serverPort` (3773) and the rest have defaults. Then:

```sh
node bd/relay/render.ts --input relay.json --out relay-kit
```

The kit refuses a name or port it cannot place safely and names the problem; it writes nothing
on the machine beyond the `relay-kit` folder.

### 5. On the VPS: nginx and sshd

Copy `relay-kit/relay/` to the VPS.

- **nginx.** Put `nginx-stream.conf` where nginx finds it, and make sure `nginx.conf` has a
  `stream` block that includes it, at the end of the file and outside the `http` block:

  ```nginx
  stream {
      include /etc/nginx/streams-enabled/*.conf;
  }
  ```

  Create that `streams-enabled` folder and put the file in it. It listens on port 443, routes each
  connection by the name in its TLS handshake, and prepends the device's address. A name it does
  not know is closed. Its log holds the time, the device's address, the name and the byte counts.
  Check with `sudo nginx -t`, then `sudo systemctl reload nginx`.

- **sshd.** Put `sshd-match.conf` in `/etc/ssh/sshd_config.d/` (or append it to the end of
  `/etc/ssh/sshd_config`). It allows each account one remote forward, on loopback, and nothing
  else. Check with `sudo sshd -t`, then `sudo systemctl reload ssh`. `GatewayPorts` must stay
  `no`, which is its default.

- **The keys.** For each machine, put its line from `relay-kit/relay/authorized_keys/` in
  `~bdrelay-studio/.ssh/authorized_keys` on the VPS (mode 600, owned by that account). The line
  carries the same restrictions as the sshd block, on the key itself.

### 6. On the machine: Caddy and the tunnel

Copy `relay-kit/machine/studio/` to the machine.

- **The VPS's host key.** The tunnel refuses a relay it does not know. Save the VPS's key once,
  after checking its fingerprint against the VPS console (`ssh-keygen -lf
  /etc/ssh/ssh_host_ed25519_key.pub` on the VPS):

  ```sh
  ssh-keyscan -t ed25519 relay.example.invalid > ~/.ssh/bdcode-relay-studio.known_hosts
  ```

- **Caddy.** Point your Caddy service at `Caddyfile`, or run it from a terminal:

  ```sh
  caddy run --config Caddyfile --adapter caddyfile
  ```

  It listens on the machine's loopback only, where the tunnel delivers connections, and gets
  the certificate for `studio.example.invalid` from Let's Encrypt over the tunnel the first time
  it starts. So the tunnel must be up first. Keep Caddy running; it renews the certificate about
  every two months the same way.

- **The tunnel.** Put `bdcode-relay-studio.service` in `~/.config/systemd/user/`, then:

  ```sh
  systemctl --user daemon-reload
  systemctl --user enable --now bdcode-relay-studio.service
  ```

  It keeps the tunnel open and reconnects on its own after a network change or a relay reboot.

### 7. Check it

- On the VPS, the tunnel is up when `ss -ltn` lists `127.0.0.1:20001`.
- From anywhere, `curl -v https://studio.example.invalid/` answers from BD Code with a valid
  Let's Encrypt certificate and no certificate warning. An error about the certificate means
  Caddy has not got one yet: look at its output, and check the name resolves to the VPS and
  port 443 reaches it.
- On the VPS, the lines in `/var/log/nginx/bd_relay.access.log` hold the time, an address, the
  name and two byte counts, and nothing else.

## Pair a phone through it

Pair from a link that carries the relay address and the machine's key. On the machine:

```sh
bdcode pair --public-url https://studio.example.invalid
```

Scan the printed code on the phone, or paste the link into **Add environment**. With
**End-to-end encryption** on, the link carries the machine's key and the session is encrypted;
the phone refuses a host whose key differs. In the app, **Settings → Environments** shows the
relay address as the route in use.

A phone paired this way also learns the machine's LAN and Tailscale addresses from that
session, and uses them when it is on the same network. To add the relay to a device that is
already paired, choose **Add route** and enter the same address.

Treat pairing links as passwords, as with any other route.

## Turn it off

- **Stop the tunnel** on the machine: `systemctl --user disable --now bdcode-relay-studio.service`.
  The address stops answering at once, and devices fall back to their other routes. Stop Caddy
  too if nothing else uses it.
- **Take the machine off the relay.** On the VPS, delete the account's `authorized_keys` line
  (or the account), remove its `Match` block and its lines from the nginx file, and reload both.
  Remove the DNS record.
- **Forget the route** on each device under **Settings → Environments**, as for any route.
  Revoking a device's session on the machine works as before.

The name stays in the certificate logs. To stop using a name entirely, use a new one next time.

## Troubleshooting

- **`Host key verification failed` in the tunnel's log** (`journalctl --user -u
  bdcode-relay-studio`). The VPS's key is not in the known-hosts file, or it changed. Check it
  against the VPS console and save it again; never add a key you have not checked.
- **`remote port forwarding failed for listen port 20001`.** sshd refused the forward: the
  account's `authorized_keys` line, the sshd block and the kit's port must all agree, and the
  account must exist. The tunnel retries every ten seconds, so it recovers once you fix it.
- **The connection closes at once.** The tunnel is down, or the name is not in the nginx file.
  `ss -ltn` on the VPS and the nginx error log tell which.
- **"not allowed" on the phone.** **Private transports only** is on. The relay is a public route,
  by design: pair over Tailscale or SSH instead, or turn the setting off.
- **No certificate.** Caddy needs the tunnel up and the name pointing at the VPS when it asks.
  Start the tunnel first, check the DNS record, and read Caddy's output. It tries again on its
  own.
- **Works from home, not from mobile data.** The phone is on the LAN or Tailscale route. Turn
  Wi-Fi off to test the relay itself.

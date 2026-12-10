# Connect Outlook

Outlook (desktop, mobile, and the new Outlook) talks IMAP and authenticated SMTP. It does not use JMAP. The account password is never accepted: create an app password under Settings → App passwords and tick **IMAP** and **SMTP submission**. Those two choices appear on the Node server, which is where the listeners run.

The webmail shows the host and ports Outlook should use under Settings → Outlook. Autodiscover is served on the HTTPS site:

- `POST` and `GET /autodiscover/autodiscover.xml` (Outlook also posts `/Autodiscover/Autodiscover.xml`; the path is matched without regard to case)
- `GET /.well-known/autoconfig/mail/config-v1.1.xml`
- `GET /mail/config-v1.1.xml`

## What the owner publishes

The process binds `IMAP_PORT` (default 993, implicit TLS), `IMAP_PORT_STARTTLS` (143), `SMTPS_PORT` (465) and `SUBMISSION_PORT` (587). Clients are told `MAIL_IMAP_HOST` / `MAIL_IMAP_PORT` and `MAIL_SMTP_HOST` / `MAIL_SMTP_PORT`. When a proxy publishes a different port, set the `MAIL_*` values to the address clients dial and leave the bind ports at the defaults. A port other than 143 or 587 is advertised as implicit TLS. A proxy that forwards a high port to the STARTTLS listener needs `MAIL_IMAP_SECURITY=starttls` or `MAIL_SMTP_SECURITY=starttls`. `MAIL_SMTPS_PORT=0` hides the implicit-TLS submission server from autoconfig.

IMAP and submission do not listen until `SMTP_TLS_KEY` and `SMTP_TLS_CERT` are set. Each value is a file path inside the container, the PEM text itself (anything containing `-----BEGIN`, with real newlines or `\n`), or the base64 of that PEM. The certificate names must include every hostname clients dial (`mail.example.com`, `imap.example.com`, `smtp.example.com`). Outlook rejects a self-signed certificate. A Railway TCP proxy does not terminate TLS, so the certificate is presented by this process and the name must match the hostname in the proxy connection.

The SMTP greeting and EHLO name come from `MAIL_HOSTNAME`, then `MAIL_SMTP_HOST`, then `mail.clipsyncloud.com`. Without one of those the process would announce the container id.

Railway's HTTP domain does not open these ports. Adding a TCP proxy also rewrites the service `PORT` to the proxy's assigned port unless `PORT=8080` is set explicitly on the web service. Set that before adding the proxy and leave it, or the HTTP server and its health check move off 8080.

On the live ClipSync service, IMAP uses one Railway TCP proxy aimed at container port `1993` (`IMAP_PORT=1993`). Clients dial the proxy hostname and its public high port (`MAIL_IMAP_HOST` and `MAIL_IMAP_PORT`). SMTP submission is a separate service, `mail-smtp-relay`: socat accepts the public connection and forwards it over Railway private networking to this container's port `1465`. Every SMTP connection therefore arrives from the relay's private address. The sign-in limit is per account, plus one global cap, so that shared address (and the single address Railway's TCP proxy presents for IMAP) cannot lock every mailbox. A missing limiter refuses the attempt. The IMAP pause after 30 failures is per account too, for the same reason.

Outlook still signs in with an app password from Settings → App passwords, with **IMAP** and **SMTP submission** ticked. The account password is never accepted.

A public address from a Railway TCP proxy is `<name>.proxy.rlwy.net:<assigned high port>`. A custom domain can replace the hostname; the assigned port stays. Put that host and port in `MAIL_IMAP_HOST` and `MAIL_IMAP_PORT` (and the SMTP pair). If the Networking page still allows only one TCP proxy, one proxy cannot carry both IMAP and SMTP, which is why SMTP uses the relay. The free way to publish the standard ports on one machine is a virtual machine with a public IPv4 (Oracle Cloud Always Free is one) running this same image. The SQLite file on the Railway volume cannot be shared with a second copy of the server.

DNS for `clipsyncloud.com`, once the public host and ports are known:

| Record | Value |
|---|---|
| `autodiscover.clipsyncloud.com` | CNAME to the HTTPS host (`mail.clipsyncloud.com`) |
| `_autodiscover._tcp.clipsyncloud.com` | SRV `0 0 443 mail.clipsyncloud.com` |
| `_imaps._tcp.clipsyncloud.com` | SRV `0 0 <MAIL_IMAP_PORT> <MAIL_IMAP_HOST>` |
| `_submission._tcp.clipsyncloud.com` | SRV `0 0 <MAIL_SMTP_PORT> <MAIL_SMTP_HOST>` |
| `_submissions._tcp.clipsyncloud.com` | SRV `0 0 <MAIL_SMTPS_PORT> <MAIL_SMTP_HOST>` |

`_autodiscover._tcp` pointing at port 443 uses the certificate the HTTPS site already has. A client that dials `autodiscover.clipsyncloud.com` directly needs that name on a certificate; adding it as an HTTP custom domain does that.

New Outlook and Outlook mobile sync IMAP through Microsoft's cloud, so the published host and port have to be reachable from the internet. Microsoft's setup accepts `host:port`, which is how a Railway high port is entered when Autodiscover is not used.

## Leaving root

The default ports are all below 1024, so the container stays root while any of them is set. Dropping `RAILWAY_RUN_UID` only works after `SMTP_INBOUND_PORT`, `IMAP_PORT`, `IMAP_PORT_STARTTLS`, `SMTPS_PORT` and `SUBMISSION_PORT` are each `0` or `1024` or higher. See [Self-hosting](self-hosting.md).

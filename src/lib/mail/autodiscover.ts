import { clientMailSettings, type ClientMailSettings } from "./client-config";

/** Outlook posts this element. A DOCTYPE or entity is ignored so the body cannot expand. */
export function readAutodiscoverEmail(body: string): string {
	if (/<!DOCTYPE|<!ENTITY/i.test(body)) return "";
	const match = body.match(/<EMailAddress>\s*([^<&]{1,320})\s*<\/EMailAddress>/i);
	const email = match?.[1]?.trim() ?? "";
	return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "";
}

export function readAutoconfigEmail(url: string): string {
	const value = new URL(url).searchParams.get("emailaddress") ?? new URL(url).searchParams.get("email") ?? "";
	return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : "";
}

function xmlEscape(value: string): string {
	return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char] ?? char);
}

/** Microsoft POX. Implicit TLS is `SSL=on`; STARTTLS is `Encryption=TLS`. */
export function autodiscoverXml(settings: ClientMailSettings, email: string): string {
	const login = xmlEscape(email || "%EMAILADDRESS%");
	const imapSsl = settings.imap.security === "ssl";
	const smtpSsl = settings.smtp.security === "ssl";
	return `<?xml version="1.0" encoding="utf-8"?>
<Autodiscover xmlns="http://schemas.microsoft.com/exchange/autodiscover/responseschema/2006">
  <Response xmlns="http://schemas.microsoft.com/exchange/autodiscover/outlook/responseschema/2006a">
    <Account>
      <AccountType>email</AccountType>
      <Action>settings</Action>
      <Protocol>
        <Type>IMAP</Type>
        <Server>${xmlEscape(settings.imap.host)}</Server>
        <Port>${settings.imap.port}</Port>
        <DomainRequired>off</DomainRequired>
        <LoginName>${login}</LoginName>
        <SPA>off</SPA>
        <SSL>${imapSsl ? "on" : "off"}</SSL>
        <Encryption>${imapSsl ? "SSL" : "TLS"}</Encryption>
        <AuthRequired>on</AuthRequired>
      </Protocol>
      <Protocol>
        <Type>SMTP</Type>
        <Server>${xmlEscape(settings.smtp.host)}</Server>
        <Port>${settings.smtp.port}</Port>
        <DomainRequired>off</DomainRequired>
        <LoginName>${login}</LoginName>
        <SPA>off</SPA>
        <SSL>${smtpSsl ? "on" : "off"}</SSL>
        <Encryption>${smtpSsl ? "SSL" : "TLS"}</Encryption>
        <AuthRequired>on</AuthRequired>
        <UsePOPAuth>off</UsePOPAuth>
        <SMTPLast>off</SMTPLast>
      </Protocol>
    </Account>
  </Response>
</Autodiscover>
`;
}

function outgoing(settings: ClientMailSettings, endpoint: ClientMailSettings["imap"]): string {
	const socket = endpoint.security === "ssl" ? "SSL" : "STARTTLS";
	return `    <outgoingServer type="smtp">
      <hostname>${xmlEscape(endpoint.host)}</hostname>
      <port>${endpoint.port}</port>
      <socketType>${socket}</socketType>
      <username>%EMAILADDRESS%</username>
      <authentication>password-cleartext</authentication>
    </outgoingServer>`;
}

/** Thunderbird autoconfig 1.1. */
export function autoconfigXml(settings: ClientMailSettings): string {
	const domains = settings.domains.map((domain) => `    <domain>${xmlEscape(domain)}</domain>`).join("\n");
	const smtp = [outgoing(settings, settings.smtp), settings.smtps ? outgoing(settings, settings.smtps) : ""].filter(Boolean).join("\n");
	const socket = settings.imap.security === "ssl" ? "SSL" : "STARTTLS";
	const id = xmlEscape(settings.domains[0] ?? settings.imap.host);
	return `<?xml version="1.0" encoding="UTF-8"?>
<clientConfig version="1.1">
  <emailProvider id="${id}">
${domains}
    <displayName>${xmlEscape(settings.displayName)}</displayName>
    <incomingServer type="imap">
      <hostname>${xmlEscape(settings.imap.host)}</hostname>
      <port>${settings.imap.port}</port>
      <socketType>${socket}</socketType>
      <username>%EMAILADDRESS%</username>
      <authentication>password-cleartext</authentication>
    </incomingServer>
${smtp}
  </emailProvider>
</clientConfig>
`;
}

export function autodiscoverResponse(input: { appUrl?: string | null; requestHost?: string | null }, email: string, env?: NodeJS.ProcessEnv): string {
	return autodiscoverXml(clientMailSettings({ ...input, email }, env), email);
}

export function autoconfigResponse(input: { appUrl?: string | null; requestHost?: string | null; email?: string }, env?: NodeJS.ProcessEnv): string {
	return autoconfigXml(clientMailSettings(input, env));
}

/** Outlook posts `/Autodiscover/Autodiscover.xml`. The app routes are lowercase. */
export function canonicalDiscoveryPath(pathname: string): string | null {
	const path = pathname.split("?")[0] ?? pathname;
	const lower = path.toLowerCase();
	if (lower === "/autodiscover/autodiscover.xml") return "/autodiscover/autodiscover.xml";
	if (lower === "/.well-known/autoconfig/mail/config-v1.1.xml" || lower === "/mail/config-v1.1.xml") return lower;
	return null;
}

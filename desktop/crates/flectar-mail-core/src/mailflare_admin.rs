//! Mailflare Company Admin API client for multi-account & shared-mailbox management.
//!
//! Connects to a Mailflare server's `/api/v1/company/*` and `/api/v1/mailboxes` endpoints
//! using an Admin API key (`accounts` & `mailboxes` scopes), allowing administrators to
//! provision new company accounts, mint JMAP/DAV app passwords for instant Flectar Mail
//! sign-in, manage shared mailboxes, and suspend or remove accounts natively.

use serde::{Deserialize, Serialize};
use std::time::Duration;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CompanyDomain {
    pub id: String,
    pub hostname: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub sending_provider: Option<String>,
    #[serde(default)]
    pub receiving_provider: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CompanyAccount {
    pub id: String,
    pub email: String,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_role")]
    pub role: String,
    #[serde(default)]
    pub disabled: bool,
    #[serde(default)]
    pub mailbox_count: usize,
}

fn default_role() -> String {
    "user".to_string()
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CompanyMailbox {
    pub id: String,
    pub user_id: String,
    pub domain_id: String,
    pub address: String,
    #[serde(default)]
    pub local_part: String,
    #[serde(default)]
    pub hostname: String,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default = "default_mailbox_type")]
    pub r#type: String,
    #[serde(default)]
    pub disabled: bool,
}

fn default_mailbox_type() -> String {
    "personal".to_string()
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CompanyOverview {
    pub server_url: String,
    pub jmap_url: String,
    #[serde(default)]
    pub domains: Vec<CompanyDomain>,
    #[serde(default)]
    pub accounts: Vec<CompanyAccount>,
    #[serde(default)]
    pub mailboxes: Vec<CompanyMailbox>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MintedJmapCredentials {
    pub id: String,
    pub name: String,
    pub email: String,
    pub session_url: String,
    pub app_password: String,
    #[serde(default)]
    pub protocols: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCompanyAccountRequest {
    pub username: String,
    pub domain_id: String,
    pub password: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub role: String,
    pub create_app_password: bool,
    pub app_password_label: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCompanyAccountResponse {
    pub account: CompanyAccount,
    pub jmap: Option<MintedJmapCredentials>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MintAppPasswordResponse {
    jmap: MintedJmapCredentials,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCompanyMailboxRequest {
    pub domain_id: String,
    pub local_part: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    pub r#type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner_user_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCompanyMailboxResponse {
    pub id: String,
    pub address: String,
    pub r#type: String,
}

#[derive(Clone, Debug, Deserialize)]
struct ErrorBody {
    error: Option<serde_json::Value>,
}

pub fn normalize_server_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("Enter your Mailflare server URL (e.g. https://mail.company.com)".into());
    }
    let with_scheme = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let parsed = url::Url::parse(&with_scheme)
        .map_err(|_| "Enter a valid Mailflare server URL".to_string())?;
    if parsed.host_str().is_none() {
        return Err("Enter a valid Mailflare server hostname".into());
    }
    Ok(parsed.as_str().trim_end_matches('/').to_string())
}

pub fn jmap_discovery_url(server_url: &str) -> Result<String, String> {
    let base = normalize_server_url(server_url)?;
    Ok(format!("{base}/.well-known/jmap"))
}

fn build_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .user_agent("FlectarMail-CompanyAdmin/1.0")
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))
}

async fn parse_response<T: serde::de::DeserializeOwned>(resp: reqwest::Response) -> Result<T, String> {
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("Failed to read server response: {e}"))?;
    if !status.is_success() {
        if let Ok(err) = serde_json::from_str::<ErrorBody>(&text) {
            if let Some(msg) = err.error {
                let formatted = match msg {
                    serde_json::Value::String(s) => s,
                    other => other.to_string(),
                };
                return Err(format!("Mailflare ({status}): {formatted}"));
            }
        }
        return Err(format!("Mailflare returned HTTP {status}"));
    }
    serde_json::from_str::<T>(&text).map_err(|e| format!("Invalid Mailflare response: {e}"))
}

pub async fn fetch_overview(server_url: &str, admin_key: &str) -> Result<CompanyOverview, String> {
    let base = normalize_server_url(server_url)?;
    let key = admin_key.trim();
    if key.is_empty() {
        return Err("Enter a Mailflare Admin API key".into());
    }
    let client = build_client()?;
    let resp = client
        .get(format!("{base}/api/v1/company/overview"))
        .bearer_auth(key)
        .send()
        .await
        .map_err(|e| format!("Could not reach Mailflare server: {e}"))?;
    parse_response(resp).await
}

pub async fn create_account(
    server_url: &str,
    admin_key: &str,
    request: &CreateCompanyAccountRequest,
) -> Result<CreateCompanyAccountResponse, String> {
    let base = normalize_server_url(server_url)?;
    let key = admin_key.trim();
    if key.is_empty() {
        return Err("Enter a Mailflare Admin API key".into());
    }
    let client = build_client()?;
    let resp = client
        .post(format!("{base}/api/v1/company/accounts"))
        .bearer_auth(key)
        .json(request)
        .send()
        .await
        .map_err(|e| format!("Could not reach Mailflare server: {e}"))?;
    parse_response(resp).await
}

pub async fn mint_app_password(
    server_url: &str,
    admin_key: &str,
    account_id: &str,
    label: &str,
) -> Result<MintedJmapCredentials, String> {
    let base = normalize_server_url(server_url)?;
    let key = admin_key.trim();
    let client = build_client()?;
    let resp = client
        .post(format!("{base}/api/v1/company/accounts/{account_id}/app-password"))
        .bearer_auth(key)
        .json(&serde_json::json!({ "label": label }))
        .send()
        .await
        .map_err(|e| format!("Could not reach Mailflare server: {e}"))?;
    let parsed: MintAppPasswordResponse = parse_response(resp).await?;
    Ok(parsed.jmap)
}

pub async fn set_account_disabled(
    server_url: &str,
    admin_key: &str,
    account_id: &str,
    disabled: bool,
) -> Result<(), String> {
    let base = normalize_server_url(server_url)?;
    let key = admin_key.trim();
    let client = build_client()?;
    let resp = client
        .patch(format!("{base}/api/v1/company/accounts/{account_id}"))
        .bearer_auth(key)
        .json(&serde_json::json!({ "disabled": disabled }))
        .send()
        .await
        .map_err(|e| format!("Could not reach Mailflare server: {e}"))?;
    let _: serde_json::Value = parse_response(resp).await?;
    Ok(())
}

pub async fn delete_account(
    server_url: &str,
    admin_key: &str,
    account_id: &str,
) -> Result<(), String> {
    let base = normalize_server_url(server_url)?;
    let key = admin_key.trim();
    let client = build_client()?;
    let resp = client
        .delete(format!("{base}/api/v1/company/accounts/{account_id}"))
        .bearer_auth(key)
        .send()
        .await
        .map_err(|e| format!("Could not reach Mailflare server: {e}"))?;
    let _: serde_json::Value = parse_response(resp).await?;
    Ok(())
}

pub async fn create_mailbox(
    server_url: &str,
    admin_key: &str,
    request: &CreateCompanyMailboxRequest,
) -> Result<CreateCompanyMailboxResponse, String> {
    let base = normalize_server_url(server_url)?;
    let key = admin_key.trim();
    let client = build_client()?;
    let resp = client
        .post(format!("{base}/api/v1/mailboxes"))
        .bearer_auth(key)
        .json(request)
        .send()
        .await
        .map_err(|e| format!("Could not reach Mailflare server: {e}"))?;
    parse_response(resp).await
}

/// Exchanges a user's regular Mailflare webmail email + password for a scoped
/// device JMAP app password via `POST /api/auth/client-token`.
///
/// Returns `None` cleanly when the server is not Mailflare, when the caller
/// entered an existing app password / API key, or when the exchange fails, so
/// standard JMAP authentication can proceed uninterrupted.
pub async fn exchange_password_for_client_token(
    base_url: &str,
    email: &str,
    password: &str,
) -> Option<MintedJmapCredentials> {
    let trimmed_password = password.trim();
    if trimmed_password.is_empty()
        || trimmed_password.starts_with("mf_")
        || !email.contains('@')
    {
        return None;
    }
    let base = normalize_server_url(base_url).ok()?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .user_agent("FlectarMail-Desktop/1.0")
        .build()
        .ok()?;
    let resp = client
        .post(format!("{base}/api/auth/client-token"))
        .json(&serde_json::json!({
            "email": email.trim(),
            "password": password,
            "label": "Flectar Mail Desktop",
        }))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    resp.json::<MintedJmapCredentials>().await.ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_server_url_and_jmap_discovery() {
        assert_eq!(
            normalize_server_url("mail.clipsyncloud.com/").unwrap(),
            "https://mail.clipsyncloud.com"
        );
        assert_eq!(
            jmap_discovery_url("http://localhost:3000/").unwrap(),
            "http://localhost:3000/.well-known/jmap"
        );
        assert!(normalize_server_url("   ").is_err());
    }

    #[test]
    fn parses_company_overview_json() {
        let json = r#"{
            "serverUrl": "https://mail.clipsyncloud.com",
            "jmapUrl": "https://mail.clipsyncloud.com/.well-known/jmap",
            "domains": [{"id":"dom_1","hostname":"clipsyncloud.com","status":"active"}],
            "accounts": [{"id":"usr_1","email":"admin@clipsyncloud.com","name":"Admin","role":"admin","disabled":false,"mailboxCount":2}],
            "mailboxes": [{"id":"mbx_1","userId":"usr_1","domainId":"dom_1","address":"support@clipsyncloud.com","localPart":"support","hostname":"clipsyncloud.com","displayName":"Support","type":"shared","disabled":false}]
        }"#;
        let overview: CompanyOverview = serde_json::from_str(json).unwrap();
        assert_eq!(overview.domains.len(), 1);
        assert_eq!(overview.accounts[0].mailbox_count, 2);
        assert_eq!(overview.mailboxes[0].r#type, "shared");
    }
}

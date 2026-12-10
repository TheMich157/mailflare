//! Native controller for Settings → Company Mail (Mailflare administration).

use super::*;
use flectar_mail_core::mailflare_admin::{
    self, CompanyOverview, CreateCompanyAccountRequest, CreateCompanyMailboxRequest,
    MintedJmapCredentials,
};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

#[derive(Default, Clone, Serialize, Deserialize)]
struct SavedCompanyConfig {
    server_url: String,
    admin_api_key: String,
}

fn config_path(data_dir: &std::path::Path) -> PathBuf {
    data_dir.join("mailflare-company.json")
}

fn load_config(data_dir: &std::path::Path) -> SavedCompanyConfig {
    std::fs::read_to_string(config_path(data_dir))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn save_config(data_dir: &std::path::Path, cfg: &SavedCompanyConfig) {
    if let Ok(json) = serde_json::to_string_pretty(cfg) {
        let _ = std::fs::write(config_path(data_dir), json);
    }
}

fn apply_overview(app: &AppWindow, overview: &CompanyOverview, domains_cache: &Arc<Mutex<Vec<String>>>) {
    let admin = app.global::<CompanyAdmin>();
    admin.set_connected(true);
    admin.set_jmap_url(overview.jmap_url.clone().into());

    let domain_rows: Vec<CompanyDomainRow> = overview
        .domains
        .iter()
        .map(|d| CompanyDomainRow {
            id: d.id.clone().into(),
            hostname: d.hostname.clone().into(),
            status: d.status.clone().into(),
            providers: format!(
                "{} / {}",
                d.receiving_provider.as_deref().unwrap_or("cloudflare"),
                d.sending_provider.as_deref().unwrap_or("cloudflare")
            )
            .into(),
        })
        .collect();
    let domain_labels: Vec<slint::SharedString> = overview
        .domains
        .iter()
        .map(|d| d.hostname.clone().into())
        .collect();
    if let Ok(mut guard) = domains_cache.lock() {
        *guard = overview.domains.iter().map(|d| d.id.clone()).collect();
    }

    let account_rows: Vec<CompanyAccountRow> = overview
        .accounts
        .iter()
        .map(|a| CompanyAccountRow {
            id: a.id.clone().into(),
            email: a.email.clone().into(),
            name: a.name.clone().into(),
            role: a.role.clone().into(),
            disabled: a.disabled,
            mailbox_count: a.mailbox_count as i32,
        })
        .collect();

    let mailbox_rows: Vec<CompanyMailboxRow> = overview
        .mailboxes
        .iter()
        .map(|m| CompanyMailboxRow {
            id: m.id.clone().into(),
            address: m.address.clone().into(),
            display_name: m.display_name.clone().unwrap_or_default().into(),
            mailbox_type: m.r#type.clone().into(),
            disabled: m.disabled,
        })
        .collect();

    admin.set_domains(Rc::new(slint::VecModel::from(domain_rows)).into());
    admin.set_domain_labels(Rc::new(slint::VecModel::from(domain_labels)).into());
    admin.set_accounts(Rc::new(slint::VecModel::from(account_rows)).into());
    admin.set_mailboxes(Rc::new(slint::VecModel::from(mailbox_rows)).into());
}

fn apply_minted(app: &AppWindow, minted: &MintedJmapCredentials) {
    let admin = app.global::<CompanyAdmin>();
    admin.set_minted_email(minted.email.clone().into());
    admin.set_minted_jmap_url(minted.session_url.clone().into());
    admin.set_minted_app_password(minted.app_password.clone().into());
}

pub(super) fn register(
    app: &AppWindow,
    runtime: &tokio::runtime::Handle,
    data_dir: &std::path::Path,
) {
    let saved = load_config(data_dir);
    let admin = app.global::<CompanyAdmin>();
    if !saved.server_url.is_empty() {
        admin.set_server_url(saved.server_url.clone().into());
    }
    if !saved.admin_api_key.is_empty() {
        admin.set_admin_api_key(saved.admin_api_key.clone().into());
    }

    let domains_cache: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let data_dir = data_dir.to_path_buf();

    // 1. Connect & Refresh
    {
        let weak = app.as_weak();
        let rt = runtime.clone();
        let cache = Arc::clone(&domains_cache);
        let dir = data_dir.clone();
        admin.on_connect_and_refresh(move |server_url, admin_key| {
            let server_url = server_url.to_string();
            let admin_key = admin_key.to_string();
            save_config(
                &dir,
                &SavedCompanyConfig {
                    server_url: server_url.clone(),
                    admin_api_key: admin_key.clone(),
                },
            );
            if let Some(app) = weak.upgrade() {
                let a = app.global::<CompanyAdmin>();
                a.set_busy(true);
                a.set_status("Connecting to Mailflare…".into());
                a.set_status_is_error(false);
            }
            let weak_cb = weak.clone();
            let cache_cb = Arc::clone(&cache);
            rt.spawn(async move {
                let res = mailflare_admin::fetch_overview(&server_url, &admin_key).await;
                let _ = slint::invoke_from_event_loop(move || {
                    let Some(app) = weak_cb.upgrade() else { return };
                    let a = app.global::<CompanyAdmin>();
                    a.set_busy(false);
                    match res {
                        Ok(overview) => {
                            apply_overview(&app, &overview, &cache_cb);
                            a.set_status(
                                format!(
                                    "Connected · {} domain(s), {} account(s), {} mailbox(es)",
                                    overview.domains.len(),
                                    overview.accounts.len(),
                                    overview.mailboxes.len()
                                )
                                .into(),
                            );
                            a.set_status_is_error(false);
                        }
                        Err(err) => {
                            a.set_connected(false);
                            a.set_status(err.into());
                            a.set_status_is_error(true);
                        }
                    }
                });
            });
        });
    }

    // 2. Create Company Account + Auto-Mint JMAP Key
    {
        let weak = app.as_weak();
        let rt = runtime.clone();
        let cache = Arc::clone(&domains_cache);
        admin.on_create_account(move |username, domain_idx, display_name, password, role| {
            let Some(app) = weak.upgrade() else { return };
            let a = app.global::<CompanyAdmin>();
            let server_url = a.get_server_url().to_string();
            let admin_key = a.get_admin_api_key().to_string();
            let domain_id = cache
                .lock()
                .ok()
                .and_then(|v| v.get(domain_idx.max(0) as usize).cloned())
                .unwrap_or_default();
            if domain_id.is_empty() {
                a.set_status("Select a company domain first.".into());
                a.set_status_is_error(true);
                return;
            }
            a.set_busy(true);
            a.set_status("Creating company account…".into());
            a.set_status_is_error(false);

            let req = CreateCompanyAccountRequest {
                username: username.to_string(),
                domain_id,
                password: password.to_string(),
                name: {
                    let n = display_name.trim().to_string();
                    if n.is_empty() { None } else { Some(n) }
                },
                role: role.to_string(),
                create_app_password: true,
                app_password_label: "Flectar Mail".to_string(),
            };
            let weak_cb = weak.clone();
            let cache_cb = Arc::clone(&cache);
            rt.spawn(async move {
                let created = mailflare_admin::create_account(&server_url, &admin_key, &req).await;
                let refreshed = if created.is_ok() {
                    mailflare_admin::fetch_overview(&server_url, &admin_key).await.ok()
                } else {
                    None
                };
                let _ = slint::invoke_from_event_loop(move || {
                    let Some(app) = weak_cb.upgrade() else { return };
                    let a = app.global::<CompanyAdmin>();
                    a.set_busy(false);
                    match created {
                        Ok(resp) => {
                            if let Some(overview) = refreshed {
                                apply_overview(&app, &overview, &cache_cb);
                            }
                            if let Some(jmap) = resp.jmap {
                                apply_minted(&app, &jmap);
                                a.set_status(
                                    format!("Created {} and minted Flectar JMAP key.", resp.account.email).into(),
                                );
                            } else {
                                a.set_status(
                                    format!("Created {}. Mint the Flectar key in the web admin after confirming it is you.", resp.account.email).into(),
                                );
                            }
                            a.set_status_is_error(false);
                        }
                        Err(err) => {
                            a.set_status(err.into());
                            a.set_status_is_error(true);
                        }
                    }
                });
            });
        });
    }

    // 3. Create Shared / Personal Mailbox
    {
        let weak = app.as_weak();
        let rt = runtime.clone();
        let cache = Arc::clone(&domains_cache);
        admin.on_create_mailbox(move |local_part, domain_idx, display_name, mailbox_type| {
            let Some(app) = weak.upgrade() else { return };
            let a = app.global::<CompanyAdmin>();
            let server_url = a.get_server_url().to_string();
            let admin_key = a.get_admin_api_key().to_string();
            let domain_id = cache
                .lock()
                .ok()
                .and_then(|v| v.get(domain_idx.max(0) as usize).cloned())
                .unwrap_or_default();
            if domain_id.is_empty() {
                a.set_status("Select a company domain first.".into());
                a.set_status_is_error(true);
                return;
            }
            a.set_busy(true);
            a.set_status("Creating mailbox…".into());
            a.set_status_is_error(false);

            let req = CreateCompanyMailboxRequest {
                domain_id,
                local_part: local_part.to_string(),
                display_name: {
                    let n = display_name.trim().to_string();
                    if n.is_empty() { None } else { Some(n) }
                },
                r#type: mailbox_type.to_string(),
                owner_user_id: None,
            };
            let weak_cb = weak.clone();
            let cache_cb = Arc::clone(&cache);
            rt.spawn(async move {
                let created = mailflare_admin::create_mailbox(&server_url, &admin_key, &req).await;
                let refreshed = if created.is_ok() {
                    mailflare_admin::fetch_overview(&server_url, &admin_key).await.ok()
                } else {
                    None
                };
                let _ = slint::invoke_from_event_loop(move || {
                    let Some(app) = weak_cb.upgrade() else { return };
                    let a = app.global::<CompanyAdmin>();
                    a.set_busy(false);
                    match created {
                        Ok(resp) => {
                            if let Some(overview) = refreshed {
                                apply_overview(&app, &overview, &cache_cb);
                            }
                            a.set_status(format!("Created {} mailbox: {}", resp.r#type, resp.address).into());
                            a.set_status_is_error(false);
                        }
                        Err(err) => {
                            a.set_status(err.into());
                            a.set_status_is_error(true);
                        }
                    }
                });
            });
        });
    }

    // 4. Mint JMAP App Password for an Existing Company Account
    {
        let weak = app.as_weak();
        let rt = runtime.clone();
        admin.on_mint_app_password(move |account_id| {
            let Some(app) = weak.upgrade() else { return };
            let a = app.global::<CompanyAdmin>();
            let server_url = a.get_server_url().to_string();
            let admin_key = a.get_admin_api_key().to_string();
            a.set_busy(true);
            a.set_status("Minting Flectar JMAP app password…".into());
            a.set_status_is_error(false);
            let account_id = account_id.to_string();
            let weak_cb = weak.clone();
            rt.spawn(async move {
                let res =
                    mailflare_admin::mint_app_password(&server_url, &admin_key, &account_id, "Flectar Mail").await;
                let _ = slint::invoke_from_event_loop(move || {
                    let Some(app) = weak_cb.upgrade() else { return };
                    let a = app.global::<CompanyAdmin>();
                    a.set_busy(false);
                    match res {
                        Ok(jmap) => {
                            apply_minted(&app, &jmap);
                            a.set_status(format!("Minted JMAP key for {}.", jmap.email).into());
                            a.set_status_is_error(false);
                        }
                        Err(err) => {
                            a.set_status(err.into());
                            a.set_status_is_error(true);
                        }
                    }
                });
            });
        });
    }

    // 5. Enable / Disable Company Account
    {
        let weak = app.as_weak();
        let rt = runtime.clone();
        let cache = Arc::clone(&domains_cache);
        admin.on_toggle_account_disabled(move |account_id, disabled| {
            let Some(app) = weak.upgrade() else { return };
            let a = app.global::<CompanyAdmin>();
            let server_url = a.get_server_url().to_string();
            let admin_key = a.get_admin_api_key().to_string();
            a.set_busy(true);
            let account_id = account_id.to_string();
            let weak_cb = weak.clone();
            let cache_cb = Arc::clone(&cache);
            rt.spawn(async move {
                let res =
                    mailflare_admin::set_account_disabled(&server_url, &admin_key, &account_id, disabled).await;
                let refreshed = if res.is_ok() {
                    mailflare_admin::fetch_overview(&server_url, &admin_key).await.ok()
                } else {
                    None
                };
                let _ = slint::invoke_from_event_loop(move || {
                    let Some(app) = weak_cb.upgrade() else { return };
                    let a = app.global::<CompanyAdmin>();
                    a.set_busy(false);
                    match res {
                        Ok(()) => {
                            if let Some(overview) = refreshed {
                                apply_overview(&app, &overview, &cache_cb);
                            }
                            a.set_status(
                                if disabled { "Account disabled." } else { "Account re-enabled." }.into(),
                            );
                            a.set_status_is_error(false);
                        }
                        Err(err) => {
                            a.set_status(err.into());
                            a.set_status_is_error(true);
                        }
                    }
                });
            });
        });
    }

    // 6. Delete Managed Company Account
    {
        let weak = app.as_weak();
        let rt = runtime.clone();
        let cache = Arc::clone(&domains_cache);
        admin.on_delete_account(move |account_id| {
            let Some(app) = weak.upgrade() else { return };
            let a = app.global::<CompanyAdmin>();
            let server_url = a.get_server_url().to_string();
            let admin_key = a.get_admin_api_key().to_string();
            a.set_busy(true);
            let account_id = account_id.to_string();
            let weak_cb = weak.clone();
            let cache_cb = Arc::clone(&cache);
            rt.spawn(async move {
                let res = mailflare_admin::delete_account(&server_url, &admin_key, &account_id).await;
                let refreshed = if res.is_ok() {
                    mailflare_admin::fetch_overview(&server_url, &admin_key).await.ok()
                } else {
                    None
                };
                let _ = slint::invoke_from_event_loop(move || {
                    let Some(app) = weak_cb.upgrade() else { return };
                    let a = app.global::<CompanyAdmin>();
                    a.set_busy(false);
                    match res {
                        Ok(()) => {
                            if let Some(overview) = refreshed {
                                apply_overview(&app, &overview, &cache_cb);
                            }
                            a.set_status("Company account deleted.".into());
                            a.set_status_is_error(false);
                        }
                        Err(err) => {
                            a.set_status(err.into());
                            a.set_status_is_error(true);
                        }
                    }
                });
            });
        });
    }

    // 7. 1-Click Connect Minted Company Account into Flectar Mail (JMAP)
    {
        let weak = app.as_weak();
        admin.on_connect_minted_account(move || {
            let Some(app) = weak.upgrade() else { return };
            let a = app.global::<CompanyAdmin>();
            let email = a.get_minted_email();
            let jmap_url = a.get_minted_jmap_url();
            let password = a.get_minted_app_password();
            if email.is_empty() || jmap_url.is_empty() || password.is_empty() {
                return;
            }
            app.set_incoming_security("tls".into());
            app.set_smtp_security("tls".into());
            app.set_incoming_login("automatic".into());
            app.set_smtp_login("automatic".into());
            app.invoke_add_password_account(
                "jmap".into(),
                email.clone(),
                email,
                password,
                jmap_url,
                "".into(),
                "993".into(),
                "".into(),
                "465".into(),
            );
            a.set_status("Connecting company account to Flectar Mail via JMAP…".into());
            a.set_status_is_error(false);
        });
    }

    // 8. Dismiss minted credentials banner
    {
        let weak = app.as_weak();
        admin.on_clear_minted(move || {
            let Some(app) = weak.upgrade() else { return };
            let a = app.global::<CompanyAdmin>();
            a.set_minted_email("".into());
            a.set_minted_jmap_url("".into());
            a.set_minted_app_password("".into());
        });
    }
}

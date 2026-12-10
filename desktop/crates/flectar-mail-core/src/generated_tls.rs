//! Certificates for tests. Generated here so the repository holds no private key.
//! Integration tests compile this file on their own, so a library test build
//! does not call every constructor.
#![allow(dead_code)]

use rcgen::{BasicConstraints, CertificateParams, IsCa, KeyPair, SanType, date_time_ymd};
use std::net::{IpAddr, Ipv4Addr};
use std::sync::OnceLock;

pub struct Identity {
    pub cert: String,
    pub key: String,
}

pub struct Issued {
    pub ca: String,
    pub cert: String,
    pub key: String,
}

fn lifetime(params: &mut CertificateParams) {
    params.not_before = date_time_ymd(2020, 1, 1);
    params.not_after = date_time_ymd(2126, 1, 1);
}

fn self_signed(names: &[&str], ip: Option<Ipv4Addr>, ca: bool) -> Identity {
    let key = KeyPair::generate().unwrap();
    let mut params = CertificateParams::new(
        names
            .iter()
            .map(|name| (*name).to_owned())
            .collect::<Vec<_>>(),
    )
    .unwrap();
    if let Some(address) = ip {
        params
            .subject_alt_names
            .push(SanType::IpAddress(IpAddr::V4(address)));
    }
    if ca {
        params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    }
    lifetime(&mut params);
    let cert = params.self_signed(&key).unwrap();
    Identity {
        cert: cert.pem(),
        key: key.serialize_pem(),
    }
}

/// localhost and 127.0.0.1, the certificate the protocol tests import.
pub fn localhost() -> &'static Identity {
    static IDENTITY: OnceLock<Identity> = OnceLock::new();
    IDENTITY.get_or_init(|| self_signed(&["localhost"], Some(Ipv4Addr::LOCALHOST), false))
}

/// A name the loopback connection is not allowed to use.
pub fn wrong_host() -> &'static Identity {
    static IDENTITY: OnceLock<Identity> = OnceLock::new();
    IDENTITY.get_or_init(|| self_signed(&["wrong.example"], None, false))
}

/// Proton Bridge's local listener is a CA certificate presented as the server.
pub fn proton_bridge() -> &'static Identity {
    static IDENTITY: OnceLock<Identity> = OnceLock::new();
    IDENTITY.get_or_init(|| self_signed(&[], Some(Ipv4Addr::LOCALHOST), true))
}

/// The hosts a local stand-in for the Gmail API presents.
pub fn gmail() -> &'static Identity {
    static IDENTITY: OnceLock<Identity> = OnceLock::new();
    IDENTITY.get_or_init(|| {
        self_signed(
            &["gmail.googleapis.com", "oauth2.googleapis.com"],
            None,
            false,
        )
    })
}

/// A leaf signed by a private CA, the shape of an interception proxy.
pub fn inspected() -> &'static Issued {
    static ISSUED: OnceLock<Issued> = OnceLock::new();
    ISSUED.get_or_init(|| {
        let ca_key = KeyPair::generate().unwrap();
        let mut ca_params = CertificateParams::new(Vec::<String>::new()).unwrap();
        ca_params
            .distinguished_name
            .push(rcgen::DnType::CommonName, "Flectar Test Inspection CA");
        ca_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        lifetime(&mut ca_params);
        let ca = ca_params.self_signed(&ca_key).unwrap();

        let key = KeyPair::generate().unwrap();
        let mut params = CertificateParams::new(vec!["localhost".to_owned()]).unwrap();
        params
            .subject_alt_names
            .push(SanType::IpAddress(IpAddr::V4(Ipv4Addr::LOCALHOST)));
        lifetime(&mut params);
        let cert = params.signed_by(&key, &ca, &ca_key).unwrap();
        Issued {
            ca: ca.pem(),
            cert: cert.pem(),
            key: key.serialize_pem(),
        }
    })
}

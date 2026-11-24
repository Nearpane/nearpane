//! TLS for the signaling connection. Public certificate authorities
//! (webpki-roots) always; plus the service's own CA when it has one: a
//! server on a private network can't get a Let's Encrypt certificate and uses
//! Caddy's internal CA instead (`install-server.sh --lan`). The agent then
//! needs that CA's root certificate (`init --ca-file`, `trust-ca`).

use anyhow::{bail, Context, Result};
use rustls_pki_types::pem::PemObject;
use rustls_pki_types::CertificateDer;
use std::sync::Arc;

/// The certificates in a PEM file; at least one.
pub fn parse_pem(pem: &str) -> Result<Vec<CertificateDer<'static>>> {
    let certs = CertificateDer::pem_slice_iter(pem.as_bytes())
        .collect::<Result<Vec<_>, _>>()
        .context("read PEM certificates")?;
    if certs.is_empty() {
        bail!("no certificate in it (expected PEM: -----BEGIN CERTIFICATE-----)");
    }
    Ok(certs)
}

/// TLS settings trusting the public CAs plus `extra_ca` (PEM).
pub fn client_config(extra_ca: Option<&str>) -> Result<Arc<rustls::ClientConfig>> {
    let mut roots = rustls::RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() };
    if let Some(pem) = extra_ca {
        for cert in parse_pem(pem)? {
            roots.add(cert).context("use the CA certificate")?;
        }
    }
    let cfg = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(Arc::new(cfg))
}

/// Connector trusting the public CAs plus `extra_ca` (PEM); None = the
/// default connector (public CAs only).
pub fn connector(extra_ca: Option<&str>) -> Result<Option<tokio_tungstenite::Connector>> {
    let Some(pem) = extra_ca else { return Ok(None) };
    Ok(Some(tokio_tungstenite::Connector::Rustls(client_config(Some(pem))?)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_non_pem() {
        assert!(parse_pem("hello").is_err());
        assert!(connector(Some("hello")).is_err());
        assert!(connector(None).unwrap().is_none());
    }
}

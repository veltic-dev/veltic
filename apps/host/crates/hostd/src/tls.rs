//! Both HTTPS enrollment and the device socket use the platform's trust
//! store, including its normal certificate and hostname validation.

use crate::{Error, Result};
use rustls::ClientConfig;
use rustls_platform_verifier::BuilderVerifierExt;
use std::sync::Arc;
use tokio_tungstenite::Connector;

pub fn client_config() -> Result<ClientConfig> {
    crate::ensure_tls_provider();
    ClientConfig::builder()
        .with_platform_verifier()
        .map(|builder| builder.with_no_client_auth())
        .map_err(|e| Error(format!("loading the platform TLS verifier: {e}")))
}

pub fn websocket_connector() -> Result<Connector> {
    Ok(Connector::Rustls(Arc::new(client_config()?)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rustls::client::danger::ServerCertVerifier;
    use rustls::pki_types::{CertificateDer, ServerName, UnixTime};

    #[test]
    fn websocket_uses_rustls_with_hostname_indication() {
        let Connector::Rustls(config) = websocket_connector().expect("platform TLS connector")
        else {
            panic!("the device socket must use rustls");
        };
        assert!(config.enable_sni);
        assert!(!config.enable_early_data);
        assert!(!config.crypto_provider().cipher_suites.is_empty());
        let connection =
            rustls::ClientConnection::new(config, ServerName::try_from("app.veltic.dev").unwrap())
                .expect("TLS client for the hosted origin");
        assert!(connection.is_handshaking());
    }

    #[test]
    fn platform_verifier_rejects_an_invalid_server_certificate() {
        let config = client_config().expect("platform TLS config");
        let verifier = rustls_platform_verifier::Verifier::new(config.crypto_provider().clone())
            .expect("platform verifier");
        let result = verifier.verify_server_cert(
            &CertificateDer::from(vec![0, 1, 2, 3]),
            &[],
            &ServerName::try_from("app.veltic.dev").unwrap(),
            &[],
            UnixTime::now(),
        );
        assert!(result.is_err());
    }
}

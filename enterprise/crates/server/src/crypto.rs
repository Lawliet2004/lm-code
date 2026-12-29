//! Tokens, hashing and sealed columns, on top of established libraries.

use crate::error::{Error, Result};
use aes_gcm::aead::{Aead, AeadCore, KeyInit, OsRng, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ring::rand::SecureRandom;
use uuid::Uuid;

pub struct Sealer {
    current: Aes256Gcm,
    previous: Option<Aes256Gcm>,
}

impl Sealer {
    pub fn new(current: &[u8], previous: Option<&[u8]>) -> Result<Self> {
        let cipher = |key: &[u8]| Aes256Gcm::new_from_slice(key).map_err(Error::internal);
        Ok(Self { current: cipher(current)?, previous: previous.map(cipher).transpose()? })
    }

    /// `purpose` and the organization are authenticated, so a sealed value
    /// cannot be moved to another tenant or column.
    pub fn seal(&self, org: Uuid, purpose: &str, plain: &[u8]) -> Result<Vec<u8>> {
        let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
        let aad = format!("{org}/{purpose}");
        let sealed = self
            .current
            .encrypt(&nonce, Payload { msg: plain, aad: aad.as_bytes() })
            .map_err(|_| Error::internal("could not seal a value"))?;
        Ok([nonce.as_slice(), &sealed].concat())
    }

    pub fn open(&self, org: Uuid, purpose: &str, sealed: &[u8]) -> Result<Vec<u8>> {
        let aad = format!("{org}/{purpose}");
        let (nonce, body) = sealed.split_at_checked(12).ok_or(Error::internal("sealed value is truncated"))?;
        let payload = || Payload { msg: body, aad: aad.as_bytes() };
        self.current
            .decrypt(Nonce::from_slice(nonce), payload())
            .ok()
            .or_else(|| self.previous.as_ref()?.decrypt(Nonce::from_slice(nonce), payload()).ok())
            .ok_or(Error::internal("a sealed value could not be opened with the configured master key"))
    }

    /// Whether the current key, not the previous one, opens the value.
    pub fn is_current(&self, org: Uuid, purpose: &str, sealed: &[u8]) -> bool {
        let aad = format!("{org}/{purpose}");
        sealed.split_at_checked(12).is_some_and(|(nonce, msg)| self.current.decrypt(Nonce::from_slice(nonce), Payload { msg, aad: aad.as_bytes() }).is_ok())
    }

    pub fn open_text(&self, org: Uuid, purpose: &str, sealed: &[u8]) -> Result<String> {
        String::from_utf8(self.open(org, purpose, sealed)?).map_err(Error::internal)
    }
}

pub fn random_bytes<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0u8; N];
    ring::rand::SystemRandom::new().fill(&mut bytes).map_err(|_| Error::internal("no randomness"))?;
    Ok(bytes)
}

/// 256 random bits. The prefix lets secret scanners recognize a leaked token.
pub fn token(prefix: &str) -> Result<String> {
    Ok(format!("{prefix}_{}", URL_SAFE_NO_PAD.encode(random_bytes::<32>()?)))
}

/// Tokens are random and long, so a plain hash is enough to store them.
pub fn hash(token: &str) -> String {
    lmcode_enterprise_core::canonical::sha256_hex(token)
}

pub fn same(left: &str, right: &str) -> bool {
    subtle::ConstantTimeEq::ct_eq(left.as_bytes(), right.as_bytes()).into()
}

/// PKCE S256.
pub fn challenge(verifier: &str) -> String {
    use sha2::Digest;
    URL_SAFE_NO_PAD.encode(sha2::Sha256::digest(verifier.as_bytes()))
}

pub fn hmac_hex(key: &[u8], message: &[u8]) -> String {
    use hmac::Mac;
    let mut mac = <hmac::Hmac<sha2::Sha256> as Mac>::new_from_slice(key).expect("HMAC accepts any key length");
    mac.update(message);
    lmcode_enterprise_core::canonical::hex(&mac.finalize().into_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sealed_values_are_bound_to_tenant_and_purpose_and_survive_rotation() {
        let (old, new) = ([1u8; 32], [2u8; 32]);
        let (org, other) = (Uuid::new_v4(), Uuid::new_v4());
        let before = Sealer::new(&old, None).unwrap();
        let sealed = before.seal(org, "provider", b"credential").unwrap();
        assert!(!sealed.windows(10).any(|w| w == b"credential"));
        assert_eq!(before.open(org, "provider", &sealed).unwrap(), b"credential");
        assert!(before.open(other, "provider", &sealed).is_err());
        assert!(before.open(org, "webhook", &sealed).is_err());
        assert!(before.open(org, "provider", &sealed[..5]).is_err());
        let after = Sealer::new(&new, Some(&old)).unwrap();
        assert_eq!(after.open(org, "provider", &sealed).unwrap(), b"credential");
        assert!(Sealer::new(&new, None).unwrap().open(org, "provider", &sealed).is_err());
    }

    #[test]
    fn pkce_matches_the_rfc_example() {
        assert_eq!(challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    }
}

//! Signed policy bundles.
//!
//! The server signs what applies to one user on one device. The desktop app
//! verifies the signature with a pinned key before it trusts a bundle, whether
//! it came from the network, a cache or a file.

use crate::policy::PolicyLayer;
use base64::{engine::general_purpose::STANDARD, Engine};
use ring::signature::{Ed25519KeyPair, KeyPair, UnparsedPublicKey, ED25519};
use serde::{Deserialize, Serialize};

pub const BUNDLE_SCHEMA: &str = "lmcode.policy-bundle/1";
/// Tolerated clock difference between the server and the device.
const CLOCK_SKEW_SECONDS: i64 = 300;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BundlePayload {
    pub schema: String,
    pub organization_id: String,
    pub organization_name: String,
    /// Empty for a bundle that an administrator distributes as a file.
    #[serde(default)]
    pub user_id: Option<String>,
    #[serde(default)]
    pub device_id: Option<String>,
    /// Projects of this user. A project layer applies only while the open
    /// workspace belongs to that project.
    #[serde(default)]
    pub projects: Vec<BundleProject>,
    /// Increases with every policy change. A device refuses an older one.
    pub revision: i64,
    /// Unix seconds.
    pub issued_at: i64,
    pub expires_at: i64,
    pub layers: Vec<PolicyLayer>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleProject {
    pub id: String,
    pub name: String,
    /// Repository URLs or folder names that identify the project on a device.
    pub matchers: Vec<String>,
}

impl BundleProject {
    /// Whether a workspace folder or one of its Git remotes belongs here.
    pub fn matches(&self, folder: &str, remotes: &[String]) -> bool {
        let path = crate::paths::normalize(folder);
        let name = path.trim_end_matches('/').rsplit('/').next().unwrap_or(&path).to_string();
        self.matchers.iter().any(|matcher| {
            if matcher.contains("://") || matcher.contains('@') || matcher.matches('/').count() >= 2 && !matcher.starts_with(['/', '~', '*']) {
                remotes.iter().any(|remote| repository(remote).eq_ignore_ascii_case(&repository(matcher)))
            } else {
                crate::pattern::matches(matcher, &name) || crate::paths::glob(matcher, &path)
            }
        })
    }
}

/// `host/owner/name` for the URL forms Git accepts.
fn repository(url: &str) -> String {
    let rest = url.trim().split_once("://").map_or(url.trim(), |(_, rest)| rest);
    let rest = rest.split_once('@').filter(|(user, _)| !user.contains('/')).map_or(rest, |(_, rest)| rest);
    rest.replacen(':', "/", 1).trim_end_matches('/').trim_end_matches(".git").to_string()
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignedBundle {
    pub key_id: String,
    /// Base64 of the exact signed bytes, so no re-serialization is involved.
    pub payload: String,
    pub signature: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrustedKey {
    pub key_id: String,
    /// Base64 of the 32-byte Ed25519 public key.
    pub public_key: String,
}

/// A new key signed by the key it replaces.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Endorsement {
    pub key: TrustedKey,
    pub endorsed_by: String,
    pub signature: String,
}

impl Endorsement {
    pub fn text(key: &TrustedKey) -> String {
        format!("lmcode.key-endorsement/1\n{}\n{}", key.key_id, key.public_key)
    }
}

/// Extend the trusted keys with every key they vouch for, directly or in turn.
pub fn follow_rotation(keys: &mut Vec<TrustedKey>, endorsements: &[Endorsement]) {
    for _ in 0..endorsements.len() {
        let before = keys.len();
        for item in endorsements.iter().filter(|item| STANDARD.decode(&item.key.public_key).is_ok_and(|raw| key_id(&raw) == item.key.key_id)) {
            let known = keys.iter().any(|key| key.key_id == item.key.key_id);
            let valid = keys
                .iter()
                .find(|key| key.key_id == item.endorsed_by)
                .is_some_and(|key| verify_bytes(key, Endorsement::text(&item.key).as_bytes(), &item.signature));
            if !known && valid {
                keys.push(item.key.clone());
            }
        }
        if keys.len() == before {
            break;
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BundleError {
    UnknownKey,
    BadSignature,
    Malformed,
    WrongOrganization,
    WrongAudience,
    NotYetValid,
    Expired,
    /// Older than a bundle this device already accepted.
    RolledBack,
}

impl BundleError {
    pub fn message(self) -> &'static str {
        match self {
            Self::UnknownKey => "The policy was signed with a key this device does not trust.",
            Self::BadSignature => "The policy signature is not valid.",
            Self::Malformed => "The policy could not be read by this version of LM Code.",
            Self::WrongOrganization => "The policy belongs to another organization.",
            Self::WrongAudience => "The policy was issued for another user or device.",
            Self::NotYetValid => "The policy is not valid yet. Check this computer's clock.",
            Self::Expired => "The policy has expired.",
            Self::RolledBack => "The policy is older than the one already in use.",
        }
    }
}

pub struct Signer {
    pair: Ed25519KeyPair,
    pub key_id: String,
}

impl Signer {
    /// Create a key. The returned bytes are the private key in PKCS#8 form.
    pub fn generate() -> Result<(Self, Vec<u8>), String> {
        let document = Ed25519KeyPair::generate_pkcs8(&ring::rand::SystemRandom::new())
            .map_err(|_| "Could not create a signing key.")?;
        Ok((Self::from_pkcs8(document.as_ref())?, document.as_ref().to_vec()))
    }

    pub fn from_pkcs8(bytes: &[u8]) -> Result<Self, String> {
        let pair = Ed25519KeyPair::from_pkcs8(bytes).map_err(|_| "The signing key is not valid.")?;
        let key_id = key_id(pair.public_key().as_ref());
        Ok(Self { pair, key_id })
    }

    pub fn trusted_key(&self) -> TrustedKey {
        TrustedKey {
            key_id: self.key_id.clone(),
            public_key: STANDARD.encode(self.pair.public_key().as_ref()),
        }
    }

    pub fn sign_bytes(&self, bytes: &[u8]) -> String {
        STANDARD.encode(self.pair.sign(bytes).as_ref())
    }

    pub fn sign(&self, payload: &BundlePayload) -> Result<SignedBundle, String> {
        let bytes = serde_json::to_vec(payload).map_err(|error| error.to_string())?;
        Ok(SignedBundle {
            key_id: self.key_id.clone(),
            signature: self.sign_bytes(&bytes),
            payload: STANDARD.encode(bytes),
        })
    }
}

fn key_id(public_key: &[u8]) -> String {
    crate::canonical::sha256_hex(public_key)[..16].to_string()
}

pub fn verify_bytes(key: &TrustedKey, bytes: &[u8], signature: &str) -> bool {
    let (Ok(public), Ok(signature)) = (STANDARD.decode(&key.public_key), STANDARD.decode(signature)) else {
        return false;
    };
    UnparsedPublicKey::new(&ED25519, public).verify(bytes, &signature).is_ok()
}

/// What this device expects from a bundle.
#[derive(Clone, Copy, Debug)]
pub struct Expectation<'a> {
    pub organization_id: &'a str,
    pub user_id: Option<&'a str>,
    pub device_id: Option<&'a str>,
    /// The highest revision accepted so far.
    pub min_revision: i64,
    /// Unix seconds.
    pub now: i64,
}

impl SignedBundle {
    /// Check the signature, the audience and rollback, but not expiry.
    ///
    /// An expired bundle is still authentic. The caller needs its content to
    /// decide what stays available offline.
    pub fn open(&self, keys: &[TrustedKey], expect: Expectation<'_>) -> Result<BundlePayload, BundleError> {
        let key = keys.iter().find(|key| key.key_id == self.key_id).ok_or(BundleError::UnknownKey)?;
        let bytes = STANDARD.decode(&self.payload).map_err(|_| BundleError::Malformed)?;
        if !verify_bytes(key, &bytes, &self.signature) {
            return Err(BundleError::BadSignature);
        }
        let payload: BundlePayload = serde_json::from_slice(&bytes).map_err(|_| BundleError::Malformed)?;
        if payload.schema != BUNDLE_SCHEMA || payload.layers.iter().any(|layer| !layer.document.validate().is_empty()) {
            return Err(BundleError::Malformed);
        }
        if payload.organization_id != expect.organization_id {
            return Err(BundleError::WrongOrganization);
        }
        let other = |bound: &Option<String>, actual: Option<&str>| bound.as_deref().is_some_and(|id| Some(id) != actual);
        if other(&payload.user_id, expect.user_id) || other(&payload.device_id, expect.device_id) {
            return Err(BundleError::WrongAudience);
        }
        if payload.issued_at > expect.now + CLOCK_SKEW_SECONDS {
            return Err(BundleError::NotYetValid);
        }
        if payload.revision < expect.min_revision {
            return Err(BundleError::RolledBack);
        }
        Ok(payload)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn payload() -> BundlePayload {
        BundlePayload {
            schema: BUNDLE_SCHEMA.into(),
            organization_id: "org".into(),
            organization_name: "Acme".into(),
            user_id: Some("user".into()),
            device_id: Some("device".into()),
            projects: Vec::new(),
            revision: 5,
            issued_at: 1000,
            expires_at: 2000,
            layers: vec![],
        }
    }
    fn expect() -> Expectation<'static> {
        Expectation { organization_id: "org", user_id: Some("user"), device_id: Some("device"), min_revision: 5, now: 1500 }
    }

    #[test]
    fn a_signed_bundle_round_trips_and_every_mismatch_is_refused() {
        let (signer, private) = Signer::generate().unwrap();
        let keys = [signer.trusted_key()];
        assert_eq!(Signer::from_pkcs8(&private).unwrap().key_id, signer.key_id);
        let bundle = signer.sign(&payload()).unwrap();
        assert_eq!(bundle.open(&keys, expect()).unwrap(), payload());
        for (expectation, error) in [
            (Expectation { organization_id: "other", ..expect() }, BundleError::WrongOrganization),
            (Expectation { user_id: Some("mallory"), ..expect() }, BundleError::WrongAudience),
            (Expectation { device_id: None, ..expect() }, BundleError::WrongAudience),
            (Expectation { min_revision: 6, ..expect() }, BundleError::RolledBack),
            (Expectation { now: 0, ..expect() }, BundleError::NotYetValid),
        ] {
            assert_eq!(bundle.open(&keys, expectation), Err(error));
        }
    }

    #[test]
    fn projects_match_by_repository_or_folder() {
        let project = |matcher: &str| BundleProject { id: "p".into(), name: "P".into(), matchers: vec![matcher.into()] };
        let remotes = vec!["git@github.com:acme/payments.git".to_string()];
        assert!(project("https://github.com/acme/payments").matches("/home/a/checkout", &remotes));
        assert!(project("github.com/acme/payments").matches("/home/a/checkout", &remotes));
        assert!(!project("https://github.com/acme/other").matches("/home/a/payments", &remotes));
        assert!(project("payments").matches("/home/a/payments/", &[]));
        assert!(!project("payments").matches("/home/a/payments-old", &[]));
    }

    #[test]
    fn rotation_is_followed_only_through_trusted_keys() {
        let (first, second, third) = (Signer::generate().unwrap().0, Signer::generate().unwrap().0, Signer::generate().unwrap().0);
        let endorse = |by: &Signer, new: &Signer| Endorsement {
            key: new.trusted_key(),
            endorsed_by: by.key_id.clone(),
            signature: by.sign_bytes(Endorsement::text(&new.trusted_key()).as_bytes()),
        };
        let mut keys = vec![first.trusted_key()];
        follow_rotation(&mut keys, &[endorse(&second, &third), endorse(&first, &second)]);
        assert_eq!(keys.len(), 3);
        let (attacker, _) = Signer::generate().unwrap();
        let mut keys = vec![first.trusted_key()];
        let mut forged = endorse(&attacker, &attacker);
        forged.endorsed_by = first.key_id.clone();
        follow_rotation(&mut keys, &[forged, endorse(&attacker, &second)]);
        assert_eq!(keys.len(), 1);
    }

    #[test]
    fn tampering_and_foreign_keys_are_detected() {
        let (signer, _) = Signer::generate().unwrap();
        let (attacker, _) = Signer::generate().unwrap();
        let keys = [signer.trusted_key()];
        let mut changed = signer.sign(&payload()).unwrap();
        changed.payload = STANDARD.encode(serde_json::to_vec(&BundlePayload { revision: 99, ..payload() }).unwrap());
        assert_eq!(changed.open(&keys, expect()), Err(BundleError::BadSignature));
        let foreign = attacker.sign(&payload()).unwrap();
        assert_eq!(foreign.open(&keys, expect()), Err(BundleError::UnknownKey));
        let forged = SignedBundle { key_id: signer.key_id.clone(), ..foreign };
        assert_eq!(forged.open(&keys, expect()), Err(BundleError::BadSignature));
    }
}

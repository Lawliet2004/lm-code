//! Policy, data-protection and audit primitives shared by the LM Code desktop
//! app and the enterprise server.
//!
//! This crate performs no I/O. The desktop app enforces with it and the server
//! simulates with it, so both always reach the same decision.

pub mod audit;
pub mod bundle;
pub mod canonical;
pub mod classify;
pub mod dlp;
pub mod evaluate;
pub mod pattern;
pub mod paths;
pub mod policy;
pub mod review;
pub mod templates;

pub use evaluate::{Decision, EffectivePolicy, Reason};
pub use policy::{Effect, PolicyDocument, PolicyLayer, Scope};

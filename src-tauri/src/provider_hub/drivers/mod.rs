//! Built-in provider driver modules and shared registry factory.

pub mod acp;
pub mod antigravity;
pub mod claude;
pub mod cli_agents;
pub mod codex;
pub mod copilot;
pub mod grok;
pub(crate) mod native;
pub mod opencode;
mod prepared;

use crate::provider_hub::{registry::DriverRegistry, types::ProviderDriverKind};
use std::sync::OnceLock;

/// Global immutable registry of all built-in CLI/protocol provider drivers.
pub fn registry() -> &'static DriverRegistry {
    static REGISTRY: OnceLock<DriverRegistry> = OnceLock::new();
    REGISTRY.get_or_init(|| {
        DriverRegistry::new(vec![
            Box::new(codex::CodexDriver),
            Box::new(claude::ClaudeDriver),
            Box::new(grok::GrokDriver),
            Box::new(antigravity::AntigravityDriver),
            Box::new(opencode::OpenCodeDriver),
            Box::new(copilot::CopilotDriver),
            Box::new(cli_agents::CliAgentDriver(ProviderDriverKind::Cursor)),
            Box::new(cli_agents::CliAgentDriver(ProviderDriverKind::Kiro)),
            Box::new(cli_agents::CliAgentDriver(ProviderDriverKind::Fx)),
            Box::new(cli_agents::CliAgentDriver(ProviderDriverKind::Muse)),
            Box::new(cli_agents::CliAgentDriver(ProviderDriverKind::Pi)),
            Box::new(acp::AcpDriver),
        ])
    })
}

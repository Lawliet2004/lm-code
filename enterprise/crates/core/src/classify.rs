//! Data classification levels and the rules that assign them.

use crate::policy::{ClassificationRule, ClassifyBy, PolicyLayer};
use serde::{Deserialize, Serialize};

/// The order is the sensitivity order. Content derived from several sources
/// takes the highest level among them.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Public,
    /// Content that no rule labels counts as internal, not public.
    #[default]
    Internal,
    Confidential,
    Restricted,
}

impl Level {
    pub fn label(self) -> &'static str {
        match self {
            Self::Public => "Public",
            Self::Internal => "Internal",
            Self::Confidential => "Confidential",
            Self::Restricted => "Restricted",
        }
    }
}

/// What is known about a piece of content.
#[derive(Clone, Copy, Debug, Default)]
pub struct Subject<'a> {
    pub project_id: Option<&'a str>,
    pub workspace: Option<&'a str>,
    pub path: Option<&'a str>,
    pub detectors: &'a [String],
}

/// The highest level any rule assigns, or the highest default.
pub fn classify(layers: &[PolicyLayer], subject: Subject<'_>) -> Level {
    let matched = layers
        .iter()
        .flat_map(|layer| &layer.document.classification.rules)
        .filter(|rule| applies(rule, subject))
        .map(|rule| rule.level)
        .max();
    let default = layers
        .iter()
        .filter_map(|layer| layer.document.classification.default)
        .max()
        .unwrap_or_default();
    // An explicit label may lower the default (a public documentation folder),
    // but never another matching rule.
    matched.unwrap_or(default)
}

fn applies(rule: &ClassificationRule, subject: Subject<'_>) -> bool {
    match rule.by {
        ClassifyBy::Project => subject
            .project_id
            .is_some_and(|id| crate::pattern::matches(&rule.value, id)),
        ClassifyBy::Workspace => subject.workspace.is_some_and(|workspace| {
            let name = workspace.trim_end_matches(['/', '\\']);
            let name = name.rsplit(['/', '\\']).next().unwrap_or(name);
            crate::pattern::matches(&rule.value, name) || crate::paths::glob(&rule.value, workspace)
        }),
        ClassifyBy::Path => subject
            .path
            .is_some_and(|path| crate::paths::glob(&rule.value, path)),
        ClassifyBy::FileType => subject.path.is_some_and(|path| {
            let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
            name.rsplit_once('.').is_some_and(|(_, extension)| {
                extension.eq_ignore_ascii_case(rule.value.trim_start_matches('.'))
            })
        }),
        ClassifyBy::Detector => subject
            .detectors
            .iter()
            .any(|detector| crate::pattern::matches(&rule.value, detector)),
    }
}

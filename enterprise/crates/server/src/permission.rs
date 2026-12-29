//! Permissions and built-in roles.

macro_rules! permissions {
    ($($variant:ident = $name:literal, $label:literal;)*) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
        pub enum Permission { $($variant),* }
        impl Permission {
            pub const ALL: &'static [Permission] = &[$(Permission::$variant),*];
            pub fn as_str(self) -> &'static str { match self { $(Self::$variant => $name),* } }
            pub fn label(self) -> &'static str { match self { $(Self::$variant => $label),* } }
            pub fn parse(name: &str) -> Option<Self> { match name { $($name => Some(Self::$variant),)* _ => None } }
        }
    };
}

permissions! {
    OrgRead = "organization.read", "View the organization";
    OrgManage = "organization.manage", "Change organization settings";
    MembersRead = "members.read", "View members";
    MembersManage = "members.manage", "Invite, change and deactivate members";
    TeamsRead = "teams.read", "View teams and departments";
    TeamsManage = "teams.manage", "Manage teams and departments";
    ProjectsRead = "projects.read", "View projects";
    ProjectsManage = "projects.manage", "Manage projects";
    RolesRead = "roles.read", "View roles and assignments";
    RolesManage = "roles.manage", "Create custom roles";
    RolesAssign = "roles.assign", "Assign roles";
    IdentityManage = "identity.manage", "Configure sign-in and provisioning";
    DevicesRead = "devices.read", "View devices";
    DevicesManage = "devices.manage", "Revoke devices";
    PoliciesRead = "policies.read", "View policies";
    PoliciesWrite = "policies.write", "Draft policies";
    PoliciesPublish = "policies.publish", "Publish, assign and roll back policies";
    ProvidersRead = "providers.read", "View AI providers and models";
    ProvidersManage = "providers.manage", "Manage AI providers, models and credentials";
    AuditRead = "audit.read", "Search the audit log";
    AuditExport = "audit.export", "Export audit events and evidence";
    AuditManage = "audit.manage", "Change retention and deletion settings";
    IncidentsRead = "incidents.read", "View security incidents";
    IncidentsManage = "incidents.manage", "Assign and resolve incidents";
    SecurityApprove = "approvals.security", "Decide data protection requests";
    UsageRead = "usage.read", "View usage for everyone";
    BudgetsRead = "budgets.read", "View budgets";
    BudgetsManage = "budgets.manage", "Manage budgets and prices";
    BudgetApprove = "approvals.budget", "Decide spending requests";
    IntegrationsManage = "integrations.manage", "Manage event delivery";
    KnowledgeRead = "knowledge.read", "Search shared knowledge";
    KnowledgeManage = "knowledge.manage", "Manage knowledge sources";
    ResourcesRead = "resources.read", "Use shared resources";
    ResourcesWrite = "resources.write", "Draft shared resources";
    ResourcesApprove = "resources.approve", "Review and publish shared resources";
    SharingRead = "sharing.read", "Open items shared with you";
    SharingCreate = "sharing.create", "Share conversations and artifacts";
    GatewayUse = "gateway.use", "Send requests through the AI gateway";
}

use Permission::*;

/// The least anyone in the organization can do.
const MEMBER: &[Permission] = &[OrgRead, ProjectsRead, KnowledgeRead, ResourcesRead, SharingRead];
const DEVELOPER: &[Permission] = &[OrgRead, ProjectsRead, KnowledgeRead, ResourcesRead, ResourcesWrite, SharingRead, SharingCreate, GatewayUse, TeamsRead];
const TEAM_MANAGER: &[Permission] = &[
    OrgRead, ProjectsRead, ProjectsManage, KnowledgeRead, ResourcesRead, ResourcesWrite, SharingRead, SharingCreate,
    GatewayUse, TeamsRead, TeamsManage, MembersRead, UsageRead, BudgetsRead,
];
const AUDITOR: &[Permission] = &[
    OrgRead, MembersRead, TeamsRead, ProjectsRead, RolesRead, DevicesRead, PoliciesRead, ProvidersRead, AuditRead,
    AuditExport, IncidentsRead, UsageRead, BudgetsRead,
];
const BILLING: &[Permission] = &[OrgRead, TeamsRead, ProjectsRead, MembersRead, ProvidersRead, UsageRead, BudgetsRead, BudgetsManage, BudgetApprove];
/// Controls what is allowed. Cannot change who has which role.
const SECURITY: &[Permission] = &[
    OrgRead, MembersRead, TeamsRead, ProjectsRead, RolesRead, IdentityManage, DevicesRead, DevicesManage, PoliciesRead,
    PoliciesWrite, PoliciesPublish, ProvidersRead, ProvidersManage, AuditRead, AuditExport, AuditManage, IncidentsRead,
    IncidentsManage, SecurityApprove, IntegrationsManage, KnowledgeRead, ResourcesRead, ResourcesApprove, SharingRead,
];
/// Runs the organization. Cannot publish policies, change audit retention or
/// approve spending, so no single administrator can loosen a control and
/// remove the evidence.
const ADMINISTRATOR: &[Permission] = &[
    OrgRead, OrgManage, MembersRead, MembersManage, TeamsRead, TeamsManage, ProjectsRead, ProjectsManage, RolesRead,
    RolesManage, RolesAssign, DevicesRead, DevicesManage, PoliciesRead, PoliciesWrite, ProvidersRead, ProvidersManage,
    AuditRead, IncidentsRead, UsageRead, BudgetsRead, KnowledgeRead, KnowledgeManage, ResourcesRead, ResourcesWrite,
    ResourcesApprove, SharingRead, SharingCreate, GatewayUse,
];

pub struct Builtin {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub permissions: &'static [Permission],
}

pub const BUILTIN: &[Builtin] = &[
    Builtin { id: "owner", name: "Organization Owner", description: "Every permission. Only an owner can add another owner.", permissions: Permission::ALL },
    Builtin { id: "administrator", name: "Administrator", description: "Manages people, teams, devices and resources.", permissions: ADMINISTRATOR },
    Builtin { id: "securityAdministrator", name: "Security Administrator", description: "Manages policies, sign-in, audit and incidents.", permissions: SECURITY },
    Builtin { id: "billingAdministrator", name: "Billing Administrator", description: "Manages budgets, prices and spending requests.", permissions: BILLING },
    Builtin { id: "teamManager", name: "Team Manager", description: "Manages projects and members of assigned teams.", permissions: TEAM_MANAGER },
    Builtin { id: "developer", name: "Developer", description: "Uses AI, knowledge, resources and sharing.", permissions: DEVELOPER },
    Builtin { id: "auditor", name: "Auditor", description: "Reads configuration, audit events and usage.", permissions: AUDITOR },
    Builtin { id: "member", name: "Read-only Member", description: "Reads projects, knowledge and shared items.", permissions: MEMBER },
];

pub fn builtin(id: &str) -> Option<&'static Builtin> {
    BUILTIN.iter().find(|role| role.id == id)
}

/// Permissions that stay useful when limited to one team or project. The
/// rest always act on the whole organization and are ignored in such a role.
pub fn scopable(permission: Permission) -> bool {
    matches!(
        permission,
        TeamsRead | TeamsManage | ProjectsRead | ProjectsManage | MembersRead | UsageRead | BudgetsRead | SharingRead | SharingCreate | KnowledgeRead | ResourcesRead | ResourcesWrite
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duties_are_separated() {
        let has = |role: &str, permission| builtin(role).unwrap().permissions.contains(&permission);
        assert!(!has("administrator", PoliciesPublish) && !has("administrator", AuditManage) && !has("administrator", BudgetsManage));
        assert!(!has("securityAdministrator", RolesAssign) && !has("securityAdministrator", MembersManage) && !has("securityAdministrator", BudgetsManage));
        assert!(!has("billingAdministrator", PoliciesRead) && !has("billingAdministrator", AuditRead));
        for read_only in ["auditor", "member"] {
            let writes = builtin(read_only).unwrap().permissions.iter().filter(|p| {
                let name = p.as_str();
                [".manage", ".write", ".publish", ".assign", ".approve", ".create", ".use"].iter().any(|s| name.ends_with(s)) || name.starts_with("approvals")
            });
            assert_eq!(writes.count(), 0, "{read_only}");
        }
        assert!(Permission::ALL.iter().all(|p| Permission::parse(p.as_str()) == Some(*p)));
    }
}

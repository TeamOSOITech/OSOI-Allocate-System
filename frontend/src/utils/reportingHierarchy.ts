// Role hierarchy used ONLY for the "Reporting Manager" dropdown.
// Lowest -> highest. A person's reporting manager must be STRICTLY
// higher than the person's own role (same role or lower is never shown).
//   Team Member < Vertical Head < Process Lead < Ops Manager
//   < Audit Manager < Global Admin (SUPER_ADMIN)
export const REPORTING_ROLE_ORDER = [
    "TEAM_MEMBER",
    "HR",
    "VERTICAL_HEAD",
    "PROCESS_LEAD",
    "OPS_MANAGER",
    "AUDIT_MANAGER",
    "SUPER_ADMIN",
];

export const roleLevel = (role?: string | null): number =>
    REPORTING_ROLE_ORDER.indexOf(String(role || "").toUpperCase());

// true only if `managerRole` is strictly senior to `employeeRole`.
// Unknown/empty role on either side -> false.
export const canBeReportingManager = (
    managerRole?: string | null,
    employeeRole?: string | null
): boolean => {
    const m = roleLevel(managerRole);
    const e = roleLevel(employeeRole);
    return m !== -1 && e !== -1 && m > e;
};

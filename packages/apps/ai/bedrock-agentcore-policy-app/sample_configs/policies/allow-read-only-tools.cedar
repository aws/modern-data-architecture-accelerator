// Illustrative only - the action and principal entities come from the AgentCore
// Policy Cedar schema generated for your gateway's tools, not from MDAA. Writing
// the Cedar statements themselves is site-specific and out of scope for this
// module; it provides the mechanism (Policy Engine, Policy resource, rollout
// discipline) that runs them.
//
// A gateway target is itself an action group, so one rule can cover every tool
// the target serves. The target-substitution token below resolves to the
// target's MDAA-sanitized name at synth.
//
// `resource` must name a specific AgentCore::Gateway: CreatePolicy rejects a
// bare/wildcard resource, and once `action` is constrained it also rejects the
// type-only `resource is AgentCore::Gateway` form. The gateway-ARN token
// resolves this at synth.
//
// `principal` is constrained to one caller: the default analyzer mode rejects a
// permit with an unconstrained principal as overly permissive.
//
// Default deny means nothing beyond this permit is allowed.
permit (
    principal == AgentCore::IamEntity::"arn:aws:sts::111122223333:assumed-role/SupportAgentRole",
    action in AgentCore::Action::"{{target:support-kb}}",
    resource == AgentCore::Gateway::"{{gateway_arn}}"
);

// Illustrative only - see allow-read-only-tools.cedar for why the entities
// here are placeholders, not MDAA-defined names.
//
// The target-substitution syntax below (a target key wrapped in double braces,
// prefixed "target:") resolves to the exact MDAA-sanitized name of the gateway
// target with that key (set via gatewayReference in the module config). The
// Gateway prefixes every tool name with its target's name, so a rule written
// against a hardcoded prefix breaks the moment that name changes (truncation, a
// renamed module, a different environment). Written once here, it tracks the
// real deployed name automatically.
//
// This permit names a single tool rather than the whole target group.
permit (
    principal == AgentCore::IamEntity::"arn:aws:sts::111122223333:assumed-role/SupportAgentRole",
    action == AgentCore::Action::"{{target:support-tools}}___getOrderStatus",
    resource == AgentCore::Gateway::"{{gateway_arn}}"
);

// Illustrative only - the action and principal entities come from the AgentCore Policy Cedar
// schema generated for the gateway's tools, not from MDAA.
//
// The gateway-ARN token below resolves to this gateway's own ARN, and the target token to the
// deployed name of the `claims` gateway target, both taken from the same stack at synth. No
// gatewayReference is needed when the policies are defined inline on the gateway.
//
// `principal` is constrained to one caller: the default analyzer mode rejects a permit with an
// unconstrained principal as overly permissive.
permit (
    principal == AgentCore::IamEntity::"arn:aws:sts::111122223333:assumed-role/ClaimsAgentRole",
    action == AgentCore::Action::"{{target:claims}}___getClaimStatus",
    resource == AgentCore::Gateway::"{{gateway_arn}}"
);

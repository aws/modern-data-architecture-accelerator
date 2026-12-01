// Illustrative only - see allow-read-only-tools.cedar for why the entities
// here are placeholders, not MDAA-defined names.
//
// Forbid always wins: no permit elsewhere in the engine can override this,
// regardless of which policy is evaluated first.
//
// AgentCore generates the Cedar schema from the gateway's tool manifest and it
// cannot be extended, so a rule can only use what that schema provides: the
// gateway's targets as action groups, the tool arguments under `context.input`,
// and the caller's identity on `principal`. This rule blocks one role from every
// tool the support-tools target serves. To condition on a tool argument instead,
// use `context.input.<argument>`.
//
// The gateway-ARN and target tokens below resolve at synth from gatewayReference
// in the module config.
forbid (
    principal == AgentCore::IamEntity::"arn:aws:sts::111122223333:assumed-role/ContractorRole",
    action in AgentCore::Action::"{{target:support-tools}}",
    resource == AgentCore::Gateway::"{{gateway_arn}}"
);

// Illustrative only - see allow-read-claims.cedar for why the entities here are placeholders.
//
// Forbid always wins: no permit in the engine can override this, whichever policy is evaluated first.
forbid (
    principal == AgentCore::IamEntity::"arn:aws:sts::111122223333:assumed-role/ContractorRole",
    action in AgentCore::Action::"{{target:claims}}",
    resource == AgentCore::Gateway::"{{gateway_arn}}"
);

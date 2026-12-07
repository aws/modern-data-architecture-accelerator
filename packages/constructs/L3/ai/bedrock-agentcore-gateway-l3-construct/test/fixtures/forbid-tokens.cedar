forbid (
    principal,
    action == AgentCore::Action::"{{target:weather}}___tool",
    resource == AgentCore::Gateway::"{{gateway_arn}}"
);

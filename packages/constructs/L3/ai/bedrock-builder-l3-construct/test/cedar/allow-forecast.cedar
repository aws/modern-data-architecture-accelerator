permit (
    principal == AgentCore::IamEntity::"arn:aws:sts::111122223333:assumed-role/AgentRole",
    action == AgentCore::Action::"{{target:forecast}}___getWeather",
    resource == AgentCore::Gateway::"{{gateway_arn}}"
);

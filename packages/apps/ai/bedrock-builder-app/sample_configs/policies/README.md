# Cedar policies for the inline gateway sample

`sample-config-gateway-inline-policy.yaml` reads the `.cedar` files in this folder. Authoring Cedar is site-specific and out of scope for MDAA; see [docs.cedarpolicy.com](https://docs.cedarpolicy.com/) for the language and the Bedrock AgentCore Policy documentation for the entities a gateway exposes (its targets as action groups, tool arguments under `context.input`, the caller on `principal`).

Two tokens are resolved by MDAA at synth, from the gateway's own stack:

- the gateway-ARN token, written with double braces around `gateway_arn`, becomes this gateway's ARN
- the target token, written with double braces around `target:<key>`, becomes the deployed name of that gateway target (a key from the gateway's `targets`)

`resource` must name a specific `AgentCore::Gateway`, and `principal` should be constrained to one caller: the default analyzer mode rejects a `permit` with an unconstrained principal.

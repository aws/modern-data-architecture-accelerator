# Bedrock AgentCore Policy

> **Note:** This documentation is also available in a rendered format [here](https://aws.github.io/modern-data-architecture-accelerator/packages/apps/ai/bedrock-agentcore-policy-app/index.html).

Deploys an Amazon Bedrock AgentCore Policy Engine and its Cedar policies — the deterministic, out-of-band authorization layer that governs which tools a Gateway-fronted agent can call, and with what arguments. Policies are evaluated outside the model's reasoning loop, so no amount of prompt manipulation changes the outcome. Use this module alongside `@aws-mdaa/bedrock-builder`'s Gateway to add fine-grained tool authorization.

---

## Deployed Resources

**Policy Engine** - One `AWS::BedrockAgentCore::PolicyEngine` that evaluates Cedar policies for an attached gateway.

**Policies** - One `AWS::BedrockAgentCore::Policy` per entry in the `policies` map, each reading its Cedar statement from a file (`cedarFile`) rather than inline YAML.

**KMS Key** - A customer-managed key encrypting the engine and every policy under it. Provide `kmsKeyArn` to reuse an existing key, or omit it to have the module create one.

**SSM Parameters** - The engine's ARN/ID, the KMS key ARN, and each policy's ARN/ID, all for cross-module consumption - most notably by a `bedrock-builder` gateway attaching this engine.

For full construct-level detail (the Cedar authoring model, the KMS grant model, why there's no log-delivery pipeline, and SSM parameter paths), see the [L3 construct README](../../../constructs/L3/ai/bedrock-agentcore-policy-l3-construct/README.md).

---

## Security/Compliance Details

- **Encryption at Rest** - Customer-managed KMS key (CMK) encryption is mandatory (module-created, with `dataAdminRoles` granted key-admin access, or an existing key via `kmsKeyArn`); no unencrypted policy engine can be deployed.
- **No Silent Enforcement Default** - `enforcementMode` is required on every policy. `ACTIVE` additionally requires `validationMode: FAIL_ON_ANY_FINDINGS` explicitly - neither an unset value nor `IGNORE_ALL_FINDINGS` is accepted on an already-enforcing policy. An unset value would get AWS's `FAIL_ON_ANY_FINDINGS` anyway; the explicit value keeps the check visible in config. `IGNORE_ALL_FINDINGS` skips only the analyzer's semantic analysis (the Cedar schema checks always run). Because AWS's analyzer can report a narrowly targeted `forbid` as overly restrictive, an `ACTIVE` guardrail `forbid` that the analyzer flags cannot be deployed through this module: deploy it in `LOG_ONLY` with `IGNORE_ALL_FINDINGS`, or widen its scope until the analyzer accepts it.
- **Cedar's Guarantees** - Default deny, forbid-always-wins, deterministic evaluation, and formal analyzability (the Cedar analyzer can prove properties of a policy before deploy). If Policy cannot access the engine's KMS key, decisions on resources that key encrypts are denied ([Policy encryption](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/policy-encryption.html)). A gateway attached in `LOG_ONLY` lets every call through regardless of policy outcome.
- **Fail-Fast Validation** - A policy-name collision, a missing/empty Cedar file, or an auto-created key with no same-account admin role all fail at synth, not deploy.
- **No Vended Log Delivery** - AgentCore Policy has no CloudWatch Logs delivery pipeline to provision. Decision visibility is AWS's always-on CloudWatch metrics plus Gateway span data when tracing is enabled on the attached gateway - see the L3 README's "Decision Visibility" section.

### Rollout Discipline

Every new policy should start at `enforcementMode: LOG_ONLY` - observed, not enforced - and be validated against real traffic before promotion to `ACTIVE`. This is the expected path, not an optional step.

### Cedar Authoring

Authoring Cedar statements themselves is out of scope for this module - tool authorization is site-specific. See `sample_configs/policies/README.md` for a minimal Cedar syntax primer and starter templates, and [docs.cedarpolicy.com](https://docs.cedarpolicy.com/) for the full language reference.

### Attaching to a Gateway

Attaching this engine to a `bedrock-builder` gateway is configured on the gateway itself, not here - see the comprehensive sample config below for the `gateways.<name>.policyEngine` block.

**Single-owner gateways.** When one team owns both the gateway and its policies, skip this module: the `bedrock-builder` gateway can create its own engine and Cedar policies in its stack with `gateways.<name>.policyEngine.policies`, in one deploy and with no `gatewayReference` (see [Cedar policies in the gateway's stack](../bedrock-builder-app/README.md#cedar-policies-in-the-gateways-stack)). Use this module when the policies are owned or reviewed separately from the gateway, or one engine is shared by several gateways. To move a deployed gateway between the two, see [Migrating from the Policy module](../bedrock-builder-app/README.md#migrating-from-the-policy-module). The three-step bootstrap below applies only to that separate-module path.

**Bootstrap order.** When a policy's `cedarFile` also uses `gatewayReference` (below) to point back at that same gateway, the two modules read each other's SSM-published output - this module's `gatewayReference.arn` reads the gateway's ARN, and the gateway's `policyEngine.policyEngineArn`/`kmsKeyArn` read this module's engine/key ARNs. On a fresh environment, deploy in three steps, not two: (1) this module with neither `gatewayReference` nor `policies` (the engine alone - each policy is validated against the gateways the engine is attached to, so none can be created yet), (2) the gateway module, attached in `LOG_ONLY`, (3) this module again, with `gatewayReference` and `policies` added.

**Ordering on later deploys.** A full `mdaa deploy` runs this module (stage 1) before `bedrock-builder` (stage 2), so two cases need care:

- A change that adds a gateway target and a policy for its tools must deploy `bedrock-builder` first. Otherwise the policy stack fails, because the new tools are not yet in the gateway's schema, and the CLI aborts the run.
- After a gateway is replaced, `{{gateway_arn}}` keeps the old ARN until this module is redeployed. Until then an `ACTIVE` `forbid` scoped to the gateway stops matching. Redeploy this module after any gateway replacement.

### Cedar Token Substitution

Set `gatewayReference` to identify the gateway a policy's Cedar statements are written against, and `{{gateway_arn}}` / `{{target:<key>}}` tokens in every policy's `cedarFile` are substituted with that gateway's real ARN and its targets' MDAA-sanitized tool-name prefixes - see the [L3 construct README's Cedar Token Substitution section](../../../constructs/L3/ai/bedrock-agentcore-policy-l3-construct/README.md#cedar-token-substitution) for the full mechanics, and the comprehensive sample config below for a working example of both tokens.

---

## Configuration

### MDAA Config

```yaml
# mdaa.yaml
agentcore-policy: # Module Name can be customized
  module_path: '@aws-mdaa/bedrock-agentcore-policy' # Must match module NPM package name
  module_configs:
    - ./agentcore-policy.yaml # Filename/path can be customized
```

### Module Config Samples and Variants

#### Minimal Configuration

Deploys one Policy Engine (module-created CMK) with a single policy in `LOG_ONLY`.

[sample-config-minimal.yaml](sample_configs/sample-config-minimal.yaml)

```yaml
--8<-- "target/docs/packages/apps/ai/bedrock-agentcore-policy-app/sample_configs/sample-config-minimal.yaml"
```

#### Comprehensive Configuration

Covers an existing CMK, three policies (one `ACTIVE`, two `LOG_ONLY`), both `validationMode` branches, `gatewayReference` with both Cedar tokens, and the gateway-attachment snippet.

[sample-config-comprehensive.yaml](sample_configs/sample-config-comprehensive.yaml)

```yaml
--8<-- "target/docs/packages/apps/ai/bedrock-agentcore-policy-app/sample_configs/sample-config-comprehensive.yaml"
```

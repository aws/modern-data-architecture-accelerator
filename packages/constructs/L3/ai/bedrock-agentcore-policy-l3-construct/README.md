# Bedrock AgentCore Policy L3 Construct

This construct provides a high-level abstraction for creating an Amazon Bedrock AgentCore Policy Engine and its Cedar policies — the deterministic, out-of-band authorization layer for Gateway-fronted agent tool calls.

It is an orchestration (L3) construct: it resolves the engine's customer-managed KMS CMK (created or referenced), reads each policy's Cedar statement from its `cedarFile`, and wires them into the compliant `MdaaAgentcorePolicyEngine` / `MdaaAgentcorePolicy` L2 constructs (`@aws-mdaa/bedrock-constructs`), which own the resource-level compliance invariants (CMK always applied, `enforcementMode` required with no default, name sanitized).

## Features

- **Compliance-by-Default Encryption**: A customer-managed KMS CMK is always applied — created automatically (with `dataAdminRoles` granted key-admin access) or referenced via `kmsKeyArn`. The engine never creates, imports, or mutates an imported key.
- **No Default Enforcement**: `enforcementMode` is required on every policy, with no fallback to AWS's own default (`ACTIVE`). `ACTIVE` requires `validationMode: FAIL_ON_ANY_FINDINGS` explicitly — both `validationMode: IGNORE_ALL_FINDINGS` and an unset `validationMode` are rejected, so the analyzer check is visible in config and an already-enforcing policy cannot skip its semantic analysis. An unset value would get AWS's `FAIL_ON_ANY_FINDINGS` anyway; `IGNORE_ALL_FINDINGS` skips only the semantic analysis, the schema checks always run.
- **Cedar by File, Not Inline**: Each policy's Cedar statement is read from a `cedarFile` on disk at synth, so it is reviewable and diffable in version control like any other code change. This construct does not author, generate, or translate Cedar.
- **Gateway/Target Token Substitution**: Optional `gatewayReference` substitutes `{{gateway_arn}}` and `{{target:<key>}}` tokens in every policy's `cedarFile`, so the same file works across environments without hardcoding a deploy-time ARN or re-deriving MDAA's gateway-target naming by hand. See [Cedar Token Substitution](#cedar-token-substitution).
- **SSM Parameter Storage**: Automatic storage of the engine's ARN/ID, each policy's ARN/ID, and the KMS key ARN.

## Usage

```typescript
import { BedrockAgentcorePolicyL3Construct, PolicyEnforcementMode } from '@aws-mdaa/bedrock-agentcore-policy-l3-construct';

const policy = new BedrockAgentcorePolicyL3Construct(this, 'ToolAuthz', {
  policyEngine: {
    name: 'tool-authz',
    description: 'Cedar authorization for gateway tool calls',
  },
  // Required because allow-read-only-tools.cedar uses the {{gateway_arn}} and {{target:<key>}} tokens
  gatewayReference: {
    arn: 'ssm-domain:/bedrock-builder/gateway/support-gateway/arn',
    moduleName: 'bedrock-builder',
  },
  policies: {
    'allow-read-tools': {
      description: 'Permits the support agent role to call the knowledge base tool',
      cedarFile: './policies/allow-read-only-tools.cedar',
      enforcementMode: PolicyEnforcementMode.LOG_ONLY,
    },
  },
  dataAdminRoles: [{ name: 'Admin' }],
  naming: naming,
  roleHelper: roleHelper,
});
```

## Configuration Options

- `policyEngine.name`: Name of the policy engine (required). MDAA-named and sanitized to the Policy Engine name pattern `^[A-Za-z][A-Za-z0-9_]*$` — letters, digits, and underscores only, starting with a letter. This is a **different charset from Gateway's** (which allows hyphens, not underscores) — do not assume the two sanitize the same way.
- `policyEngine.description`: Optional description (1-4096 characters).
- `policies`: Map of Cedar policies to register against the engine, keyed by a logical policy name (optional — an engine with zero policies is valid, useful for reviewing the engine in `LOG_ONLY` before any policy exists). See [Policies](#policies).
- `dataAdminRoles`: **Required.** Admin roles granted key-admin access to a module-created CMK. Pass `[]` when `kmsKeyArn` supplies an existing key (it is unused in that case, but the field itself is still required — the module makes no silent assumption about who should administer a key it did not create).
- `kmsKeyArn`: Optional existing customer-managed KMS key ARN. Omit to have the module create one. See [KMS Encryption](#kms-encryption).

### Policies

Each policy sets:

- `description` (optional): 1-4096 characters.
- `cedarFile` (required): Path to a file containing the Cedar policy statement, read verbatim at synth. A relative path (`./` or `../`) is resolved by MDAA's config loader against the config file's own directory before this construct sees it — this construct only reads the resolved path. An empty or unreadable file fails synth with an error naming the policy and path.
- `enforcementMode` (required, no default): `ACTIVE` or `LOG_ONLY`. AWS's own CloudFormation default for `Policy.EnforcementMode` is `ACTIVE`; this field is required specifically so a config author cannot default into enforcement. `LOG_ONLY` is the documented starting point for every new policy — validate against real traffic before promoting to `ACTIVE`.
- `validationMode` (optional): `FAIL_ON_ANY_FINDINGS` or `IGNORE_ALL_FINDINGS`, controlling how the Cedar analyzer's findings are handled by AgentCore's `CreatePolicy`/`UpdatePolicy` call at deploy time — **this construct does not run the analyzer itself**, it only passes the setting through. `enforcementMode: ACTIVE` requires `validationMode: FAIL_ON_ANY_FINDINGS` explicitly; both `IGNORE_ALL_FINDINGS` and an unset `validationMode` are rejected at synth. Unset means AWS's `FAIL_ON_ANY_FINDINGS` (schema checks plus semantic analysis); `IGNORE_ALL_FINDINGS` skips only the semantic analysis.

**Creation order.** Policies are created one at a time, in the order they are listed in `policies`. With `validationMode: FAIL_ON_ANY_FINDINGS`, AgentCore validates each new policy against the policies already in the engine, so a `forbid` that narrows a `permit` is rejected as "Overly Restrictive" if it is created first. List each `permit` before the `forbid`s that narrow it. Deploys with many policies are slower because they are not created in parallel.

Two policy keys that sanitize to the same AWS `Policy` name (e.g. `my.policy` and `my-policy`, both of which map to `my_policy` since any character outside `[0-9a-zA-Z_]` becomes `_`) fail synth with an error naming the colliding keys, rather than a deploy-time `ConflictException`.

Authoring the Cedar statements themselves is out of scope for this construct — see the module's `sample_configs/policies/README.md` Cedar primer for a minimal syntax walkthrough and starter templates.

## Cedar Token Substitution

Two values a Cedar statement cannot hardcode and still work across environments: the attached gateway's ARN (includes a generated suffix, unknown until deploy) and a gateway target's MDAA-sanitized name (known at synth, but not computable by this construct on its own — see below). Set `gatewayReference` to substitute both as plain tokens in every policy's `cedarFile`:

```yaml
gatewayReference:
  arn: 'ssm-domain:/bedrock-builder/gateway/support-gateway/arn'
  moduleName: 'bedrock-builder' # the Gateway module's own mdaa.yaml module key
```

- `{{gateway_arn}}` → replaced verbatim with `gatewayReference.arn`, e.g. `resource == AgentCore::Gateway::"{{gateway_arn}}"`. Accepts a literal ARN or an `ssm:`/`ssm-domain:`/`ssm-env:` reference to the gateway module's own published ARN parameter — MDAA's config loader resolves the reference to a CDK token before this construct runs, which this construct splices into the Cedar text unmodified. A raw `{{resolve:...}}` string is rejected, since its braces trip the leftover-token check.
- `{{target:<key>}}` → replaced with the exact sanitized name the **Gateway** module assigns the target with that key (via the shared `deriveGatewayTargetName`), so `AgentCore::Action::"{{target:scm}}___create_branch"` matches the real tool name even when truncation/hashing changes it. This construct and the Gateway module are separate stacks with no object reference between them, and each MDAA module is its own CDK app. Only the module name is re-scoped (`gatewayReference.moduleName`, the Gateway module's own `mdaa.yaml` module key, matched case-insensitively), so the Gateway module must share this module's org, env, domain and custom naming. Otherwise the derived target name differs and `CreatePolicy` fails at deploy with "Action ... is not defined in the schema".

A `cedarFile` with neither token is unaffected, whether or not `gatewayReference` is set. A `cedarFile` that uses either token **without** `gatewayReference` configured fails synth, naming the policy, rather than deploying a Cedar statement with the literal `{{...}}` text still in it.

**Substitution is a blind string match — including inside Cedar comments.** A `//` comment that happens to contain the literal token syntax (e.g. documenting it generically as `{{target:<key>}}`) gets substituted too, same as the real rule. Describe the syntax in prose without reproducing it literally if you need to mention it in a comment.

## KMS Encryption

- `kmsKeyArn` omitted: the construct creates an `MdaaKmsKey`, with `dataAdminRoles` granted key-admin access. `createParams`/`createOutputs` are forwarded to this key, so disabling either suppresses the key's own SSM parameters/outputs along with the Policy resources'.
- `kmsKeyArn` provided: the construct imports the key by ARN (`kms.Key.fromKeyArn`) and adds no grants to it — it is a pure key consumer, exactly like the Gateway construct's `kmsKey` pattern.

**The grant model differs from Gateway.** AgentCore Policy performs KMS operations via a [Forward Access Session](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_forward_access_sessions.html): `CreatePolicyEngine` calls `kms:CreateGrant` using the *deploying principal's own credentials*, not a service principal. So an imported key's policy must authorize the account's IAM principals directly (`kms:CreateGrant`, `kms:Decrypt`, `kms:GenerateDataKey`, `kms:DescribeKey`, scoped via `kms:ViaService: bedrock-agentcore.{region}.amazonaws.com`) — not `bedrock-agentcore.amazonaws.com` as a principal, which would have no effect. A module-created key's default `trustAccountIdentities` behavior (CDK's `Key` default) already satisfies this for same-account deploying principals, so no extra resource-policy statement is added here.

**Once a policy engine is encrypted with a key, AWS does not allow changing or removing it** — this is a service limitation, not something this construct enforces or can work around.

**`kmsKeyArn` accepts a literal ARN or an `ssm:`/`ssm-domain:`/`ssm-env:` reference.** MDAA's config loader resolves the latter to a CDK token before this construct sees it, which `kms.Key.fromKeyArn` accepts like any other token ARN.

## Decision Visibility (no log pipeline)

This construct provisions no CloudWatch Logs delivery pipeline for the engine or its policies. AgentCore Policy has no vended log delivery — it is absent from AWS's supported-log-delivery-source list, and AWS's own documentation states that gateway application logs do not include policy decisions. Decision visibility instead comes from:

- **CloudWatch metrics** (always on, no configuration needed here): `AllowDecisions` and `DenyDecisions` (enforced decisions only), `LogOnlyMatches` and `LogOnlyDecisionFlips` (what `LOG_ONLY` policies would have done), etc. in the `AWS/Bedrock-AgentCore` namespace, dimensioned by `PolicyEngine`, `Policy`, and `Mode`.
- **Gateway span data**, when tracing is enabled on the attached gateway — the deciding policy ID and allow/deny outcome land in the shared `aws/spans` log group. That is Gateway configuration, not this construct's.

## SSM Parameters

The construct stores the following information in SSM Parameter Store:

- Policy Engine ARN / ID: `.../policy-engine/{policy-engine-name}/arn` and `/id` (published by `MdaaAgentcorePolicyEngine`)
- Policy Engine KMS key ARN: `.../policy-engine/{policy-engine-name}/kms-key-arn` (published by this construct)
- Each Policy's ARN / ID: `.../policy/{policy-name}/arn` and `/id` (published by `MdaaAgentcorePolicy`)

These outputs let downstream modules (for example, a `bedrock-builder` gateway attaching this engine via `gateways.<name>.policyEngine`, using `policyEngineArn` and `kmsKeyArn`) resolve the engine without hardcoding ARNs.

## Dependencies

- `@aws-mdaa/bedrock-constructs`
- `@aws-mdaa/construct`
- `@aws-mdaa/iam-role-helper`
- `@aws-mdaa/kms-constructs`
- `@aws-mdaa/l3-construct`
- `@aws-mdaa/naming`
- `aws-cdk-lib`
- `constructs`

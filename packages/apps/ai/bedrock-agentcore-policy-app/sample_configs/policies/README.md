# Writing a `.cedar` file for this module

`policies.<name>.cedarFile` points at a plain-text Cedar policy statement. MDAA reads it at
synth and passes it through to `AWS::BedrockAgentCore::Policy` verbatim — it does not
parse, generate, or translate Cedar, since tool authorization is site-specific and a
translation layer would be a second place authorization logic could be subtly wrong. So the
only thing you need to get right is Cedar itself, and Cedar is deliberately small.

Full reference: **<https://docs.cedarpolicy.com/>**. This page is just enough to read and
adapt the three examples in this directory without leaving to look anything up.

## The whole language, in one shape

Every Cedar policy is one statement:

```cedar
permit (          // or forbid
    principal,    // who - the caller
    action,       // what - the tool/operation being called
    resource      // on what - the gateway (must be narrowed, never left bare - see below)
)
when {            // optional - further conditions
    <boolean expression>
};
```

- **`permit`** grants, **`forbid`** denies. Default is deny: if nothing permits a call, it's
  denied, so you only write policies for what should be allowed (plus any `forbid` you want
  to be absolute).
- **`forbid` always wins.** A matching `forbid` is never overridden by any `permit` -
  nothing else in this module makes that configurable.
- **`principal` and `action`** can be left bare (matches anything) or narrowed:
  - a single value — `action == AgentCore::Action::"support-tools___getOrderStatus"`
    (every tool action is named `<TargetName>___<ToolName>`)
  - a list — `action in [AgentCore::Action::"support-tools___getOrderStatus", AgentCore::Action::"support-tools___cancelOrder"]`
  - a group — `action in AgentCore::Action::"support-tools"` (a gateway target is itself an
    action group covering every tool it serves - see `allow-read-only-tools.cedar`). These are
    the only action groups; you cannot define your own.
- **A bare `principal` fails the Cedar analyzer under the default `validationMode`**
  (confirmed against the live service): an unset `validationMode` means AWS's
  `FAIL_ON_ANY_FINDINGS`, whatever the `enforcementMode`. It flags any `permit` with an
  unconstrained `principal` as "Overly Permissive" - it would allow every caller, not just
  the ones you intend - and `CreatePolicy`/`UpdatePolicy` fails rather than deploy it, even in
  `LOG_ONLY`. Constrain the principal, or set `validationMode: IGNORE_ALL_FINDINGS` (which
  skips only the analyzer; the Cedar schema checks always run). For an `AWS_IAM`-authorized gateway the principal entity is
  `AgentCore::IamEntity`, and its `id` - the one to match against - is the caller's **STS
  assumed-role ARN with no session-name suffix**, not the IAM role ARN you'd write by hand:
  `principal == AgentCore::IamEntity::"arn:aws:sts::<account>:assumed-role/<RoleName>"`.
  AgentCore strips the session-name segment specifically so this stays stable across
  invocations from the same role.
- **`resource` cannot be left bare, and almost always must name a specific gateway.**
  Cedar's own grammar allows a bare `resource`, but AgentCore's `CreatePolicy`/`UpdatePolicy`
  rejects it at deploy time: _"a wildcard resource was detected... constrain the resource
  either to a specific AgentCore::Gateway resource or to the AgentCore::Gateway resource
  type."_ That error message
  reads as if the type-only form (`resource is AgentCore::Gateway`) is always enough, but it
  is only accepted when `action` is itself left unconstrained - the moment `action` names
  specific tools (the normal case; all three examples below do this), AgentCore additionally
  rejects the type-only form with a second, more specific error: _"a constrained action scope
  was encountered, please constrain the resource to a specific AgentCore::Gateway resource
  when creating tool-specific policies."_ In practice: use
  `resource == AgentCore::Gateway::"{{gateway_arn}}"` (see **Referencing a gateway and its
  targets** below) for any policy that names specific tools; `resource is AgentCore::Gateway`
  only works for the rare policy that doesn't.
- **`when { ... }`** is a boolean expression over attributes of `principal`/`action`/
  `resource` (e.g. `context.input.amount > 500` on a tool argument, or a condition on `principal`). Leave it out for an unconditional
  match.

## The examples here

- **`allow-read-only-tools.cedar`** — a `permit` for one caller, narrowing `action` to a
  whole gateway target (an action group) via `{{target:<key>}}`, and `resource` to this
  gateway via `{{gateway_arn}}`.
- **`deny-contractor-access.cedar`** — a `forbid` for one caller across a whole target.
- **`allow-scoped-tool-access.cedar`** — a `permit` for one caller narrowed to a single tool,
  `{{target:<key>}}___<tool>`.

The role names and account ID are placeholders, and the target and tool names match the
Bedrock Builder comprehensive sample (`support-gateway`). Swap them for yours: the real action
names come from your gateway's own tool manifest, not from MDAA.

## Referencing a gateway and its targets

Two values can't be hardcoded into a Cedar file and still work across environments: the
attached gateway's ARN (includes a generated suffix, unknown until deploy) and a gateway
target's MDAA-sanitized tool-name prefix (known at synth, but this module can't compute it
on its own - it's a separate stack from the Gateway module). Set `gatewayReference` in the
module config (see the comprehensive sample config) and use these tokens in any `cedarFile`:

- `{{gateway_arn}}` → the attached gateway's real ARN, e.g.
  `resource == AgentCore::Gateway::"{{gateway_arn}}"`
- `{{target:<key>}}` → the exact sanitized name the **Gateway** module assigns the target
  with that key, e.g. `AgentCore::Action::"{{target:scm}}___create_branch"` - Gateway
  prefixes every tool name with its target's name, so a rule written against a hardcoded
  prefix breaks the moment that name changes (truncation, a renamed module, a different
  environment)

A file that uses either token without `gatewayReference` configured fails synth rather than
deploying a Cedar statement with the literal `{{...}}` text still in it. Substitution is a
blind string match, including inside `//` comments - describe the syntax in prose rather
than reproducing it literally if you need to mention it in a comment.

## Before you deploy

- Set `validationMode: FAIL_ON_ANY_FINDINGS` (see the sample configs) so the Cedar
  analyzer - not a human reading the statement - catches an unsatisfiable, overly
  permissive, or overly restrictive policy. This is AWS's default when `validationMode` is
  unset; it runs the schema checks plus the semantic analysis as part of the AgentCore
  `CreatePolicy`/`UpdatePolicy` call at deploy time, not at CDK synth - MDAA does not run
  the Cedar analyzer itself, it only passes the setting through. `IGNORE_ALL_FINDINGS`
  skips only the semantic analysis; the schema checks always run. MDAA requires
  `validationMode: FAIL_ON_ANY_FINDINGS` stated explicitly on every
  `enforcementMode: ACTIVE` policy and rejects synth otherwise.
- Start every policy at `enforcementMode: LOG_ONLY`. `AllowDecisions`/`DenyDecisions` count
  only enforced (`ACTIVE`) decisions, so a `LOG_ONLY` policy never moves them. Watch
  `LogOnlyMatches` and `LogOnlyDecisionFlips` (dimension `Policy`) instead: a sustained zero
  in `LogOnlyDecisionFlips` means promoting the policy won't block current traffic. If
  tracing is enabled on the attached
  gateway, the per-call permit/forbid decision in the shared `aws/spans` log group (Gateway
  tracing - not the gateway's own application log group, which does not include policy
  decisions) shows the same thing per call. Promote the policy to `ACTIVE` once these match
  what you expect against real traffic. Use `AllowDecisions`/`DenyDecisions` to decide when
  to move a gateway attachment from `LOG_ONLY` to `ENFORCE`.
  This module has no default for `enforcementMode` specifically so you can't skip this step
  by accident. See
  the [L3 construct README's Decision Visibility section](../../../../../constructs/L3/ai/bedrock-agentcore-policy-l3-construct/README.md#decision-visibility-no-log-pipeline)
  for where this data actually comes from - this module provisions no dedicated decision-log
  pipeline (AWS does not offer one for Policy itself).
- Don't want to write Cedar by hand at all? Amazon Bedrock's natural-language policy
  authoring translates a plain-English description to Cedar for you - write the Cedar file
  from that output, then still validate it as above.

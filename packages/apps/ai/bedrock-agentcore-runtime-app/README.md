# Bedrock AgentCore Runtime

> **Note:** This documentation is also available in a rendered format [here](https://aws.github.io/modern-data-architecture-accelerator/packages/apps/ai/bedrock-agentcore-runtime-app/index.html).

Deploys Amazon Bedrock AgentCore Runtimes with custom Docker containers, VPC networking, JWT authentication, and lifecycle management. Supports both pre-built ECR images and building from local source code. Use this module when you need to run custom AI agent logic in your own containers with full control over the runtime environment and authentication.

---

## Deployed Resources

This module deploys and integrates the following resources:

<!-- TODO: Add architecture diagram -->

- **Bedrock AgentCore Runtime** — Custom agent runtime deployed in VPC mode. Supports Docker containers from ECR or built from source at deploy time.
- **Bedrock AgentCore Resource-Based Policy** (Optional) — Resource-based policy on the runtime restricting invocations to traffic originating from the configured VPC (`enforceVpcOnly`), to the IAM principals listed in `resourcePolicy.allowPrincipals`, or both. Created when either is set.
- **Bedrock AgentCore Endpoint Resource-Based Policies** (Optional) — One per runtime endpoint (DEFAULT, plus the named endpoint when `runtimeEndpoint` is configured), granting the principals listed in `resourcePolicy.allowPrincipals` invocation through it. Created when `resourcePolicy` is set. See [Restricting SigV4 callers](#restricting-sigv4-callers-resourcepolicy).
- **AgentCore Interface VPC Endpoint** (Optional) — Interface endpoint for `com.amazonaws.{region}.bedrock-agentcore` with Private DNS, a least-privilege endpoint policy, and a security group restricting ingress to the runtime's application security groups. Created when `networkConfiguration.vpcEndpoint` is configured; can also create supporting endpoints (ECR, STS, CloudWatch Logs). See [AWS Service Endpoints](#aws-service-endpoints).
- **Bedrock AgentCore Runtime Endpoint** (Optional) — API endpoint for invoking the agent runtime via Bedrock AgentCore APIs.
- **Cognito User Pool + App Client** (Optional) — Identity provider for JWT inbound auth, created when `authorizerConfiguration.customJwtAuthorizer.cognito` is configured. Includes threat protection, a strong password policy, required MFA, and agentic-workload token defaults. With `hostedUi`, also creates a **User Pool Domain** and a **Managed Login Branding** style (Cognito activates managed login only for a client that has one), and optionally an enterprise SAML/OIDC **Identity Provider**. See [Inbound Authorization](#inbound-authorization).
- **ECR Docker Image Asset** — Container image built and pushed to ECR at deploy time (when using `codePath`).
- **IAM Execution Role + Managed Policy** — Runtime execution role with permissions for ECR image access, CloudWatch Logs, X-Ray tracing, CloudWatch Metrics, Bedrock AgentCore workload identity tokens, and Bedrock model invocation. With `guardrail`, also grants use of the guardrail and by default denies model calls that do not name it (see [Bedrock Guardrail](#bedrock-guardrail)). Can use an existing role via `roleArn` or auto-create one.
- **CloudWatch Log Group** — Log group for runtime execution logs. With a `runtimeEndpoint`, the endpoint's log group is created at deploy time too, since the service creates it only on the endpoint's first invocation. Like the groups the service creates, it is kept when the stack is deleted.
- **KMS Key** — Customer-managed encryption key for the CloudWatch log groups. Also reused to encrypt a module-created alarm SNS topic when `alarms.createNotificationTopic` is true.
- **CloudWatch Data Protection Policy** — PII masking policy applied to the log groups on ingestion. Extendable via `dataProtection.additionalIdentifiers`.
- **CloudWatch Alarms** (Optional) — Error-rate and/or throttle-count alarms on the AgentCore service metrics (namespace `AWS/Bedrock-AgentCore`), created when an `alarms` block is configured. Notify an SNS topic on breach.
- **SNS Topic** (Optional) — CMK-encrypted topic for alarm notifications, created when `alarms.createNotificationTopic` is true. Alternatively, alarms notify an existing topic via `alarms.notificationTopicArn`. The `eventBridgeAlerts` rules and the auto-contain rules notify the same topic.
- **Containment Runbooks** (on by default) — A deny-all containment policy for the execution role (created unattached), `contain` and `release` Systems Manager Automation runbooks that attach and detach it, a separate automation role for each runbook, and two responder policies granting permission to start each runbook, created for you to attach to your own roles. Nothing changes for the agent until `contain` is run. Set `containment.enabled: false` to create none of it. See [Containment Runbooks](#containment-runbooks).
- **Auto-Contain Rules** (Optional) — With `containment.autoContain`, one EventBridge rule per signal that starts `contain`: by default a rule (state `ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS`) on the execution role's denied calls to listed services; with `guardDuty`, a rule on GuardDuty findings about the execution role; with `alarms`, a rule per named CloudWatch alarm entering ALARM. All share an `agentcore-autocontain-<runtime>` target role holding the contain responder policy and, with an alarms topic, each rule gets a delivery role that publishes its matches to it and a `FailedInvocations` alarm. Each rule's name and ARN are published to SSM under `eventbridge-rule/<rule>/` (`autocontain-<runtime>`, `autocontain-guardduty-<runtime>`, `autocontain-alarm-<hash>-<runtime>`). See [Automatic Containment](#automatic-containment).
- **SSM Parameters** — Runtime ARN, Runtime ID, Runtime Name, and optionally Endpoint ARN/ID, stored in Parameter Store for cross-module reference. A created Cognito pool publishes its pool ID, client ID, discovery URL, and (with a hosted UI) domain. A created alarm SNS topic and the alarms publish their own SSM parameters (topic and alarm ARN/name) via the underlying MDAA constructs. Containment publishes its runbook names, automation role ARNs and responder policy ARNs (see [Operator procedure](#operator-procedure)).

---

## Related Modules

- [Bedrock Builder](../bedrock-builder-app/README.md) — Deploy declarative AgentCore Harnesses as an alternative to custom AgentCore runtimes, and the Bedrock Guardrails a runtime's `guardrail` references
- [Bedrock Settings](../bedrock-settings-app/README.md) — Configure Bedrock model invocation audit logging for runtime model calls
- [Roles](../../governance/roles-app/README.md) — Create IAM execution roles for AgentCore runtimes

---

## Security/Compliance Details

This module is designed in alignment with MDAA security/compliance principles and CDK nag rulesets. Additional review is recommended prior to production deployment, ensuring organization-specific compliance requirements are met.

- **Encryption at Rest**:
  - CloudWatch log groups are always encrypted with a module-created customer-managed KMS key (built-in, cannot be disabled)
  - CloudWatch Data Protection always masks a built-in comprehensive set of PII identifiers on log ingestion (built-in, cannot be disabled; extendable via `dataProtection.additionalIdentifiers`)
  - Container images stored in ECR with default encryption
- **Encryption in Transit**:
  - All runtime API communications use TLS
  - X-Ray tracing data transmitted securely
- **Least Privilege**:
  - Execution role scoped to specific permissions for ECR access, CloudWatch Logs, X-Ray, and Bedrock model invocation
  - Supports using an existing role or auto-creating one with minimal required permissions
- **Guardrail Enforcement**:
  - With `guardrail`, an explicit Deny on the execution role refuses its `InvokeModel` and `InvokeModelWithResponseStream` calls (which include Converse) that do not name the configured guardrail and version, so agent code, or model-generated code using the role's credentials, cannot drop the guardrail from those calls. Guardrail input tags can still exclude parts of a prompt from evaluation (see [Bedrock Guardrail](#bedrock-guardrail))
  - The guardrail's KMS key is usable by the role only through Bedrock (`kms:ViaService`)
- **Incident Response**:
  - `contain` and `release` runbooks deny the execution role on demand, cutting off a compromised agent's AWS calls on both inbound auth paths, in sessions already running, and for credentials copied out of a session (see [Containment Runbooks](#containment-runbooks))
  - Each runbook runs as its own automation role, scoped to this runtime: the contain role can only attach the containment policy to the execution role, tag and read that role, stop this runtime's sessions, and read automation runs (read-only, to skip duplicate runs: listing on `*`, reading inputs on this account and Region's executions); the release role can only detach the policy, untag and read the role
  - Optional `containment.autoContain` starts `contain` when the execution role is denied a call to a listed service, matching only AWS-produced CloudTrail events, and optionally on GuardDuty findings about the execution role or named CloudWatch alarms, including ones forwarded from another account, with optional approvers first (see [Automatic Containment](#automatic-containment))
- **Network Isolation**:
  - Runtimes deployed in VPC mode with no public internet access unless explicitly configured via VPC routing
  - JWT authentication (custom or standard) controls runtime endpoint access
  - With `enforceVpcOnly`, the runtime's resource policy grants HTTP and WebSocket invocation to callers inside the configured VPC (only to the roles in `resourcePolicy.allowPrincipals` when that is set). It does not grant command, shell or `*ForUser` actions, which need the caller's own identity-policy grant, and every invoke action is denied from outside the VPC (see [VPC-Only Enforcement Variant](#vpc-only-enforcement-variant))
- **Inbound Authorization**:
  - On the SigV4 path, `resourcePolicy.allowPrincipals` names the only IAM principals allowed to invoke the runtime, and an explicit Deny refuses every other principal whatever its identity policy grants, wherever the `bedrock-agentcore` VPC endpoint comes from. With neither it nor an MDAA-created endpoint naming callers, synth warns that no principal restriction applies (see [Restricting SigV4 callers](#restricting-sigv4-callers-resourcepolicy))
  - A `customJwtAuthorizer` must restrict accepted tokens by audience or client; one with only a `discoveryUrl` fails at synth, and the `cognito` path supplies the created app client as the audience (see [Inbound Authorization](#inbound-authorization))
  - An MDAA-created Cognito pool requires MFA by default, enables threat protection, requires an 8+ character mixed-class password, restricts user creation to administrators, and limits account recovery to email (see [Inbound Authorization](#inbound-authorization))
  - Required MFA obliges each user to register a TOTP authenticator before their first token — see [MFA enrolment](#mfa-enrolment), and set `mfa: optional` for callers with no human present to enrol
  - Tokens default to a 15-minute lifetime rather than Cognito's 60-minute default, and the refresh token is bound to 1 day rather than Cognito's 30, so a leaked token of either kind has a comparable revocation gap
  - The app client has OAuth disabled unless a hosted UI is explicitly configured, so no implicit grant or default callback URL is created
  - SRP is always available and the plaintext-password auth flow is enabled only where no alternative exists — a hosted-UI deployment signs in through the authorization code grant instead
  - The pool is retained on stack deletion with Cognito deletion protection enabled, so an identity store cannot be destroyed by tearing down the stack
  - **Runtime does not validate that a caller owns the session it names** — a valid token plus another user's session ID is accepted. Session-to-user binding is an application responsibility under the AgentCore shared responsibility model; see [Session-to-user binding](#session-to-user-binding) for where the check belongs and a race-free pattern
- **Observability & Monitoring**:
  - Agent spans are routed to the runtime's own log group rather than the account-shared `aws/spans` group, bringing span content (prompts, model I/O, tool arguments and results) inside the same CMK encryption, retention, and PII-masking boundary as the agent's logs (see [Observability & Tracing](#observability--tracing))
  - Optional CloudWatch alarms on error rate and throttle count for production incident detection (see [Alarms](#cloudwatch-alarms))
  - Optional EventBridge rules alerting on individual security events — auth failures and out-of-band configuration changes — with optional customer-supplied remediation (see [EventBridge Alerting](#eventbridge-alerting))
  - A module-created alarm SNS topic is CMK-encrypted and enforces TLS for delivery

### Organization-Level Prerequisites

The controls above are what this module deploys. The org-level guardrails around them — SCPs, CloudTrail data events, cross-account telemetry aggregation — are documented in [AgentCore Security Prerequisites](https://github.com/aws-samples/sample-config-modern-data-architecture-accelerator/blob/main/agentic_app/security-best-practices/YOUR-RESPONSIBILITIES.md), alongside the AgentCore sample configuration.

Two items from it affect how this module behaves:

- **CloudTrail data events are off by default.** `InvokeAgentRuntime` is a data event, so until they are enabled there is no invocation audit trail and the `auth-failure` [EventBridge rule](#eventbridge-alerting) matches nothing. Enable them with the audit-trail module's [`dataEventSelectors`](../../governance/audit-trail-app/README.md#data-event-selectors), using `resourceType: AWS::BedrockAgentCore::Runtime`.
- **SCPs do not restrict OAuth/JWT callers.** For a runtime using `customJwtAuthorizer` the resource-based policy is the perimeter, which is what [`enforceVpcOnly`](#vpc-only-enforcement-variant) generates.

### Containment and Incident Response

When the agent itself is compromised, the thing to stop is its execution role: any code in the session, including code the model generates, can read the role's credentials. The module's [`contain` runbook](#containment-runbooks) denies that role on demand. The other mechanisms act on callers or on the network and still apply alongside it. An operator mid-incident should not have to follow a link to find the options, so they are listed here in the order to reach for them:

| #   | Mechanism                                                                                                                    | Scope                                                         |
| --- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| 1   | **[`contain` runbook](#containment-runbooks)** — attaches a deny-all policy to the execution role                            | One runtime's execution role (every user of a `roleArn` role) |
| 2   | **IAM/SCP deny** on `bedrock-agentcore:InvokeAgentRuntime*`                                                                  | A role, an account, or an OU                                  |
| 3   | **Remove the invocation path** — `DeleteAgentRuntimeEndpoint`, or `UpdateAgentRuntime` to an authorizer admitting no callers | One runtime                                                   |
| 4   | **Cut egress** — modify the security group or VPC routing                                                                    | One runtime's network                                         |
| 5   | **`StopRuntimeSession`**                                                                                                     | One session, by `runtimeSessionId`                            |
| 6   | **`forceAuthentication: true`** on `GetResourceOauth2Token` — agent-code change, not an operator action                      | Forces a fresh 3LO; revokes nothing                           |
| 7   | **Shorten the inbound token lifetime** (preventive)                                                                          | Every future token                                            |
| 8   | **Rotate IdP signing keys** (break glass)                                                                                    | Every token from that IdP                                     |

Five things to settle before an incident, not during one:

- **There is no single-token revocation API.** JWT validation is offline against a cached JWKS, so disabling a user or client at your IdP does not invalidate tokens already issued — they stay valid until `exp`. The smallest units you can actually cut off out of band are a single live session (5) and the agent's IAM role (1); no documented API revokes a stored user+agent credential.
- **Mechanism 2 does not reach OAuth/JWT callers**, for the same reason SCPs do not (above). On a `customJwtAuthorizer` runtime the caller-side response has to be 3 or 4 instead, so know which inbound mode each of your runtimes uses. Mechanism 1 works on both paths, because it acts on the agent rather than its callers.
- **Mechanism 7 caps how long an agent can run.** It shortens maximum invocation length as well as the revocation gap — read [Session Lifecycle and Token Expiry](#session-lifecycle-and-token-expiry) before tightening it, and on the `cognito` path note the knob is `idTokenValidityMinutes`.
- **Who may run `contain` and `release`.** Attach the module's responder policies to those roles in advance; see [Who can run it](#who-can-run-it).
- **Whether `contain` starts itself.** With [`autoContain`](#automatic-containment), the runtime's own denied calls to listed services, GuardDuty findings about its execution role, or named alarms start it, with no detection team involved, and `approvers` decide whether a human approves first.

Decision detail for mechanisms 2–8 — when each fits, who needs the permission, and what to test in advance — is in [YOUR-RESPONSIBILITIES.md § 5](https://github.com/aws-samples/sample-config-modern-data-architecture-accelerator/blob/main/agentic_app/security-best-practices/YOUR-RESPONSIBILITIES.md#5-containment-and-incident-response), which numbers them 1–7; mechanism 1 is covered in [Containment Runbooks](#containment-runbooks). One correction worth carrying: **there is no "disable runtime" action** despite AgentCore enablement material implying one — neither AgentCore API has any `Disable*`/`Enable*` operation, and `UpdateAgentRuntime` exposes no such field. Mechanism 3 is that intent's real form.

### Containment Runbooks

Every runtime gets two Systems Manager Automation runbooks, created with a normal deploy and doing nothing until started. Nothing needs to be deployed during an incident.

- **`contain`** attaches the module's containment policy to the execution role and tags the role with the containment time. The policy denies every AWS call made with the execution role except `logs:CreateLogStream` and `logs:PutLogEvents` on the runtime's own log groups, so the contained agent's activity is still recorded. Running sessions fail at their next AWS call (Bedrock included), so do new sessions, and credentials copied out of a session are denied too. Optionally it also stops the sessions passed in `SessionIds`, under the endpoint named by `Qualifier`; a session that cannot be stopped makes the `StopSessions` step fail with a message naming it, without undoing containment.
- **`release`** detaches the policy and removes the tag, but only once the **release gate** has passed: the containment time, plus the runtime's `lifecycleConfiguration.maxLifetime` (8 hours by default), plus the role's `MaxSessionDuration` (1 hour by default) — about 9 hours with defaults. A session that was running at containment keeps receiving fresh credentials until it ends, and those would work again on release. The gate covers only those sessions: invocations still arrive while contained, and every session they start or resume, including one `StopSessions` stopped, holds credentials that work the moment `release` runs. So block new invocations (mechanism 3; mechanism 2 reaches only SigV4 callers), then run `contain` again so the gate is measured from that point. The gate also assumes AgentCore's credentials expire within `MaxSessionDuration`, which IAM does not enforce for roles that AWS services assume, so revoke the role's active sessions just before release. `Force=true` skips the gate; pass it only after stopping the live sessions by ID and revoking the role's active sessions. Without the containment tag, `release` refuses unless forced.
- **Approval on either runbook.** Both take an optional `Approvers` input (IAM role ARNs, assumed-role ARNs, IAM user ARNs or user names, at most 10) and `MinRequiredApprovals` (default 1, at most the number of approvers, each approving once). With approvers, `contain` waits before attaching the policy, and `release` waits before detaching it and checks the release gate again once approved, since the role may have been contained afresh meanwhile. `Force=true` skips the gate, not the approval. The inputs are chosen per run, so they let a release require more than one approver but do not enforce it: whoever starts `release` can leave `Approvers` empty. Hold the release responder policy narrowly (see [Who can run it](#who-can-run-it)). With `autoContain`, nobody has to see containment start, so consider requiring two approvers for `release`.

What containment does **not** do: it stops neither callers nor session billing — invocations still arrive and fail — and traces and metrics from the contained agent stop, because X-Ray and CloudWatch metric calls are denied. **Containment is an outage** for the agent until release, so make automated triggers selective, or pass `Approvers` so a human approves first. Role sessions the agent assumed before containment keep that role's permissions for up to an hour, so if `policies` grant `sts:AssumeRole`, revoke those roles' active sessions too.

**Redeploying while contained.** `mdaa deploy` runs a standard change set, which compares the new template with the old one, and the role's CloudFormation update handler is not granted `iam:ListAttachedRolePolicies`, so it does not see the containment policy and leaves it and the tag in place. A drift-aware deploy (`cdk deploy --revert-drift`, or `--deployment-mode REVERT_DRIFT`) brings the role back to its template, which can detach the policy, and keeps tag keys the template does not set, so the role is released while its tag still says contained. A deploy with a new image may fail while contained, because the execution role that pulls the image from ECR is denied. After any deploy, confirm the attachment with `aws iam list-attached-role-policies --role-name <execution role>`, and run `contain` again if it is gone.

#### Operator procedure

Each runbook's `AutomationAssumeRole` defaults to that runbook's automation role, so starting one needs only the document name. Its description names the runtime ARN, the execution role and the containment policy it acts on, so check the target in the console before running it.

| When                                      | What the operator does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Before any incident                       | Deploy the module as usual. Attach the responder policies to the on-call and release roles (see [Who can run it](#who-can-run-it))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Incident, by hand                         | Start `contain`. **Console:** Systems Manager → Automation → Execute automation → _Owned by me_ → the runtime's `contain` document → Execute. **CLI:** below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Incident, automatic                       | An EventBridge rule owned by the detection team starts `contain` (see the [example rule](#example-eventbridge-trigger)), or the module's own rule does, with [`autoContain`](#automatic-containment)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Approval, when the run passed `Approvers` | An approver approves the waiting execution in the console, or with `aws ssm send-automation-signal --automation-execution-id <id> --signal-type Approve`, until `MinRequiredApprovals` different approvers have. Until then `contain` does not attach the policy, and `release` does not detach it                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Confirm containment                       | The `AttachContainmentPolicy` step reports `Success`, and `aws iam list-attached-role-policies --role-name <execution role>` lists the containment policy. A failed `StopSessions` step names the sessions it could not stop                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Release                                   | Fix the cause, block new invocations and run `contain` again, then start `release` the same way once the gate has passed, revoking the role's active sessions just before. Disable every automatic trigger first, including each rule `autoContain` creates, and afterwards restore each one to the state it had, as in [Automatic Containment](#automatic-containment). It refuses until the release gate has passed and its message gives the time the gate opens. A fix that needs a deploy either deploys while contained and then confirms the policy is still attached, or keeps invocations blocked, releases, then deploys. Pass `Force=true` only after stopping the live sessions by ID and revoking the role's active sessions |

```bash
# Same path as the runtime's other parameters, all lowercase (<runtime> is the runtime's config name
# lowercased); <env> is present only when the naming includes it
DOC=$(aws ssm get-parameter \
  --name /<org>/<domain>[/<env>]/<module>/agentruntime/<runtime>/contain-runbook-name \
  --query Parameter.Value --output text)

aws ssm start-automation-execution --document-name "$DOC"
# Optionally also stop known sessions (Qualifier defaults to the runtime's named endpoint, else DEFAULT):
#   --parameters SessionIds=<id1>,<id2>
# Optionally require approval first:
#   --parameters Approvers=arn:aws:iam::<account>:role/<approver role>
# Or require two of several approvers (release takes the same two inputs):
#   --parameters Approvers=<approver ARN 1>,<approver ARN 2>,MinRequiredApprovals=2

# Per-step status: StopSessions is not critical, so the overall status reads Success even when it
# failed, and Failed when only RecordContainmentTime, CheckContained or RecheckContained failed
# although the policy is attached
aws ssm get-automation-execution --automation-execution-id <id returned above> \
  --query "AutomationExecution.StepExecutions[].[StepName,StepStatus,FailureMessage]" --output table
```

The runtime's containment parameters, under `/<org>/<domain>[/<env>]/<module>/agentruntime/<runtime>/` (all lowercase, so `<runtime>` is the runtime's config name lowercased):

| Parameter                      | Value                                         |
| ------------------------------ | --------------------------------------------- |
| `contain-runbook-name`         | Name of the `contain` document                |
| `release-runbook-name`         | Name of the `release` document                |
| `contain-automation-role-arn`  | ARN of the role `contain` runs as             |
| `release-automation-role-arn`  | ARN of the role `release` runs as             |
| `contain-responder-policy-arn` | Policy granting permission to start `contain` |
| `release-responder-policy-arn` | Policy granting permission to start `release` |

#### Who can run it

Starting a runbook takes `ssm:StartAutomationExecution` on the document and `iam:PassRole` on that runbook's automation role. The module fixes what each automation role can do, so these grants decide who can contain and release a runtime. The module ships them as two **responder policies**, created for you to attach to your own roles; with `autoContain`, the module's auto-contain target role already holds the contain one:

| Principal                             | Attach                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Responders who may contain            | `contain-responder-policy-arn`                                                                                                                                                                                                                                                                                                              |
| Principals who may release            | `release-responder-policy-arn`                                                                                                                                                                                                                                                                                                              |
| EventBridge target role for `contain` | `contain-responder-policy-arn`                                                                                                                                                                                                                                                                                                              |
| Approvers named in `Approvers`        | Neither: grant `ssm:SendAutomationSignal` and `ssm:GetAutomationExecution` on `arn:<partition>:ssm:<region>:<account>:automation-execution/*`, and `ssm:DescribeAutomationExecutions` on `*` to find the waiting execution, yourself, since approvers are chosen per run. AWS's `AmazonSSMAutomationApproverAccess` grants all three on `*` |

Each responder policy allows starting its own runbook (by document and automation-definition ARN), passing that runbook's automation role to `ssm.amazonaws.com` only, reading its runbook-name parameter and its document, and the read-only `ssm:GetAutomationExecution`, `ssm:DescribeAutomationStepExecutions` and `iam:ListAttachedRolePolicies` calls to confirm the result. Listing documents in the console also takes `ssm:ListDocuments`, which supports only `*`, so the responder policies leave it out: grant it alongside them for console use, or start the runbook from the CLI.

- **`release` is the more sensitive grant.** It ends containment, so hold it more narrowly than `contain`: on-call can contain, and only the security lead can release, for example. The split holds in IAM, not only in the documents: the contain role cannot detach the policy, so a principal able to pass it to some other Automation document still cannot release.
- **Everything runs in the runtime's account.** Both automation roles trust `ssm.amazonaws.com` only for Automation executions in that account and region (`aws:SourceAccount` and `aws:SourceArn`), so the automation, any EventBridge rule that starts it, and that rule's target role all live there.

#### Example EventBridge trigger

For a module-created execution role, [`autoContain.guardDuty`](#automatic-containment) creates this rule for you, with `SkipIfContained` and the alarms topic. Use the template for a `roleArn` role, which `guardDuty` does not support, or for a rule the detection team owns.

This CloudFormation template starts `contain` on High-severity GuardDuty findings (7.0 and above) about the runtime's execution role, such as `Exfiltration:IAMUser/AnomalousBehavior` or `Impact:IAMUser/AnomalousBehavior`. GuardDuty has no credential-exfiltration finding for AgentCore runtime credentials (`InstanceCredentialExfiltration` covers EC2 instance credentials, `ResourceCredentialExfiltration` Lambda and ECS), so credentials copied out of a session are flagged only when their use trips another finding type. `UnauthorizedAccess:IAMUser/MaliciousIPCaller` and `UnauthorizedAccess:IAMUser/TorIPCaller`, for calls from a known malicious IP or a Tor exit node, are Medium: lower the threshold to 4 to include them. Deploy it in the runtime's account; if GuardDuty findings for that account reach EventBridge only in a delegated administrator account, forward them to an event bus in the runtime's account first.

The runtime is identified by `detail.resource.accessKeyDetails.principalId`, which for an assumed-role session is `<role unique ID>:<session name>`. The rule therefore matches the prefix `<role unique ID>:`. For a module-created role the ID is published at `/<org>/<domain>[/<env>]/<module>/role/bedrock-agentcore-runtime-<runtime>/id` (lowercase, like every path here); for a `roleArn` role, read it with `aws iam get-role --role-name <role name> --query Role.RoleId` and change the template's `ExecutionRoleId` to `Type: String` with that ID as its value. A detection source that names only the VPC, such as a DNS Firewall block alarm, does not identify one runtime when several share the VPC: either contain every runtime in the VPC, or trigger on a source that names the role.

```yaml
AWSTemplateFormatVersion: '2010-09-09'
Description: Starts an AgentCore runtime's contain runbook on GuardDuty findings about its execution role
Parameters:
  ContainRunbookName:
    Type: AWS::SSM::Parameter::Value<String>
    # All lowercase; insert /<env> after /<domain> in these paths when the naming includes it
    Default: /<org>/<domain>/<module>/agentruntime/<runtime>/contain-runbook-name
  ContainResponderPolicyArn:
    Type: AWS::SSM::Parameter::Value<String>
    Default: /<org>/<domain>/<module>/agentruntime/<runtime>/contain-responder-policy-arn
  ExecutionRoleId:
    Type: AWS::SSM::Parameter::Value<String>
    Default: /<org>/<domain>/<module>/role/bedrock-agentcore-runtime-<runtime>/id
Resources:
  ContainTargetRole:
    Type: AWS::IAM::Role
    Properties:
      AssumeRolePolicyDocument:
        Version: '2012-10-17'
        Statement:
          - Effect: Allow
            Principal:
              Service: events.amazonaws.com
            Action: sts:AssumeRole
            Condition:
              StringEquals:
                aws:SourceAccount: !Ref AWS::AccountId
      ManagedPolicyArns:
        - !Ref ContainResponderPolicyArn
  ContainOnGuardDutyFinding:
    Type: AWS::Events::Rule
    Properties:
      EventPattern:
        source:
          - aws.guardduty
        detail-type:
          - GuardDuty Finding
        detail:
          severity:
            - numeric: ['>=', 7]
          resource:
            accessKeyDetails:
              principalId:
                - prefix: !Sub '${ExecutionRoleId}:'
      Targets:
        - Id: contain
          Arn: !Sub 'arn:${AWS::Partition}:ssm:${AWS::Region}:${AWS::AccountId}:automation-definition/${ContainRunbookName}:$DEFAULT'
          RoleArn: !GetAtt ContainTargetRole.Arn
          # Runs with the runbook's defaults instead of passing the event as parameters. To require a
          # human before the outage, name approvers instead:
          #   Input: '{"Approvers": ["arn:aws:iam::<account>:role/<approver role>"]}'
          Input: '{}'
```

- **Later occurrences start `contain` again.** GuardDuty sends later occurrences of a finding to EventBridge every 6 hours by default, and as often as every 15 minutes, including for findings archived by hand. As written, each run moves the containment tag forward, so `release` keeps refusing; pass `"SkipIfContained": ["true"]` in `Input` to make runs on a contained runtime change nothing. An occurrence after release contains the runtime again either way. Before `release`, disable the rule or add a GuardDuty suppression rule for the finding: suppressed findings are not sent to EventBridge.
- **Approvals are silent.** `WaitForApproval` sends no notification and waits up to the `aws:approve` default of 7 days with the policy unattached. Alert approvers separately, for example with an SNS target on the same rule, and when you release, stop any run still waiting (`aws ssm stop-automation-execution`), since one approved after release contains the runtime again.

#### Automatic Containment

`containment.autoContain` starts `contain` with no detection team involved. The module creates one EventBridge rule in the runtime's account per signal:

- **Denied calls** (`deniedCalls`, on by default): CloudTrail events in which this runtime's execution role (`userIdentity.sessionContext.sessionIssuer.arn`) was denied a call to a listed service. A prompt-injected agent that probes its permissions makes such calls, because the role was never granted them; a working agent does not.
- **GuardDuty findings** (`guardDuty`): findings at or above `minSeverity` (default 7, High) about the execution role's sessions.
- **Alarms** (`alarms`): a named CloudWatch alarm in a named account entering ALARM, such as a DNS Firewall block alarm forwarded from a central networking account.

Every rule starts the same `contain` runbook through the same target role, with `SkipIfContained` and the same `approvers` and `minRequiredApprovals`. `guardDuty` and `alarms` are off unless configured; `deniedCalls: false` turns off the denied-calls rule, and its CloudTrail-trail prerequisite, to contain only on them. Synth fails when that leaves no signal, and when `eventSources` is set with `deniedCalls: false`. **A match is an outage:** the agent stays contained until someone runs `release`, which refuses until the release gate opens (at least about 9 hours with defaults) unless forced.

The [Automatic Containment Variant](#automatic-containment-variant) sample sets the denied-calls properties, `eventSources`, `approvers` and `minRequiredApprovals`; the [Automatic Containment Signals-Only Variant](#automatic-containment-signals-only-variant) sample sets `deniedCalls: false`, `guardDuty` and `alarms`.

**Denied calls**

- **The signal** is a single denied call to a listed `eventSource`: an `errorCode` of `AccessDenied`, `AccessDeniedException`, `Client.UnauthorizedOperation` or `UnauthorizedOperation`. Denied calls to other services do not match, and neither do the caller-side events that `eventBridgeAlerts` matches. The rule also requires a `source` beginning with `aws.`, which EventBridge reserves for AWS services, so an event forged with `events:PutEvents` cannot start `contain`.
- **The default list** is `ec2.amazonaws.com`, `cloudtrail.amazonaws.com` and `guardduty.amazonaws.com`: regional reconnaissance and defense-evasion targets that neither the module's own policy nor agent frameworks call. STS is left out because SDKs call it at startup. `eventSources` replaces the default rather than extending it. Synth fails when a listed service is one the execution role is granted, by the module (Bedrock, AgentCore, CloudWatch Logs and metrics, X-Ray, ECR) or by `policies` statements, such as `ec2.amazonaws.com` with `ec2:DescribeInstances`, because a call just outside the grant would contain a healthy agent. `monitoring.amazonaws.com` is checked against `cloudwatch:` actions. Managed policies from `policies[].policyArn`, and a `roleArn` role's grants, cannot be checked at synth, so keep their services off the list yourself.
- **Prerequisite: a CloudTrail trail** in the runtime's account and Region logging management events, both read and write. EventBridge receives CloudTrail events only through a trail with logging enabled, so without one the rule deploys cleanly and never fires. Data events are not needed. AWS documentation does not say whether an organization trail owned by another account is enough for the member account's rule, so test it before relying on it.
- **Denied read-only calls match too.** Most reconnaissance is `Describe*`, `List*` and `Get*` calls, which are read-only management events, and a rule in the default `ENABLED` state does not see them. The rule's state is `ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS`.
- **Only this Region's calls are seen.** CloudTrail delivers a regional service's events to EventBridge in the Region the call was made in, so an agent probing another Region is not matched. GuardDuty findings, which flag API calls from unexpected Regions, complement the rule; see [Example EventBridge trigger](#example-eventbridge-trigger).
- **IAM, Organizations and CloudFront are logged only in us-east-1**, as are STS calls to its global endpoint. A rule in any other Region never sees them, so synth fails when `eventSources` lists `iam.amazonaws.com`, `organizations.amazonaws.com` or `cloudfront.amazonaws.com` outside us-east-1, and warns when the Region is not known at synth.
- **With `roleArn`**, the rule matches the referenced role, so a denied call by any user of that role contains it. Synth warns, and does not check the role's grants against `eventSources`.

**GuardDuty findings**

- **The match** is `source` `aws.guardduty`, `detail-type` `GuardDuty Finding`, `detail.severity` at or above `minSeverity`, and `detail.resource.accessKeyDetails.principalId` starting with `<execution role unique ID>:`, which an assumed-role session of that role carries (see [Example EventBridge trigger](#example-eventbridge-trigger) for the finding types this catches). GuardDuty findings are account-wide, so the rule never matches on anything broader than the role ID. Low findings (below 4) never contain by default; set `minSeverity: 4` to include Medium ones such as `UnauthorizedAccess:IAMUser/MaliciousIPCaller`.
- **Only for the role the module creates.** A `roleArn` role's unique ID is not known at synth, so `guardDuty` with `roleArn` fails synth. Deploy the [example rule](#example-eventbridge-trigger) yourself for such a role.
- **Prerequisite: GuardDuty enabled** in the runtime's account and Region, with findings reaching that account's own default event bus. If findings for the account reach EventBridge only in a delegated administrator account, forward them to the runtime account's default bus first, which also needs a policy on that bus (`AWS::Events::EventBusPolicy`) allowing `events:PutEvents` from the delegated administrator account. The module creates neither; without them, the rule deploys and never fires.

**Alarms**

- **The match** is `source` `aws.cloudwatch`, `detail-type` `CloudWatch Alarm State Change`, `account` equal to the entry's `account`, `detail.alarmName` equal to its `alarmName`, and `detail.state.value` `ALARM`. An alarm of the same name in another account, or another alarm in the same account, does not match. The Region is not matched, since an account may forward alarms from several Regions, so an alarm of that name in that account matches from whichever Region forwards it. Write `account` as a quoted 12-digit ID. Each entry gets its own rule, named by a short hash of its account and alarm name, so reordering the list replaces nothing. Synth fails when an `account` is not 12 digits, an `alarmName` is blank, an entry is repeated, or there are more than 10 entries: the shared target role's trust policy names every rule, and more would exceed IAM's 2,048-character limit for it. To contain on more alarms, combine them in a composite alarm and name that.
- **Prerequisite: a policy on the runtime account's default event bus** (`AWS::Events::EventBusPolicy`) allowing `events:PutEvents` from each `alarms[].account` other than the runtime's own, plus the forwarding rule in that account. The module does not create either: whoever owns the forwarding account sets them up, and the default bus policy is shared with other owners. Without the policy, the rule deploys and never fires.
- **Anyone who can change the alarm's state can contain the runtime.** A principal in the named account with `cloudwatch:SetAlarmState` or `cloudwatch:PutMetricAlarm` on that alarm can set it to ALARM and start `contain`, so name only alarms whose account you trust that far, and set `approvers`.
- **A VPC-scoped alarm contains every runtime that names it.** A DNS Firewall block alarm names the VPC, not the agent, so every runtime in that VPC whose `alarms` lists it is contained when it fires.

**Every signal**

- **Repeated matches change nothing.** Once contained, the agent's further calls keep matching, GuardDuty sends later occurrences of a finding every 6 hours by default, and an alarm can flap, and each match starts `contain`. Every rule passes `SkipIfContained=true`, so a run on a role that already carries the containment policy skips approval, the attach and the tag, checking again after approval for runs that queued behind the first one. With `approvers`, a run also skips before its approval step while an earlier run started on the same terms (`SkipIfContained` and the same `Approvers` and `MinRequiredApprovals`, as every rule's runs are, whichever signal started them) is still pending, in progress or waiting, so a burst of matches leaves one run waiting for approval, not one per match. (Without this, every waiting run would hold one of the account's 400 slots for automations with an approval step, delaying other runtimes' `contain` and `release`.) If that run is rejected or times out, the matches during its wait start no new request; each one still notified the alarms topic, and the next match starts a fresh run. Without `approvers`, each run attaches within seconds, so no run skips for another, and a run started by hand on other terms, such as one waiting for other approvers, never holds the rules' runs back. The containment time, and so the release gate, stays where the first run put it. A run started by hand leaves `SkipIfContained` false and moves the time forward, as the release procedure needs.
- **A burst still costs a run start and a message per match.** Each match starts a `contain` run, which counts against the account's `StartAutomationExecution` rate of 1 per second (EventBridge retries throttled starts for up to 24 hours), and publishes one message to the alarms topic. The runs after the first end within seconds, but a burst can slow other automations' starts in the account and Region for a while after it ends. See the [Systems Manager quotas](https://docs.aws.amazon.com/general/latest/gr/ssm.html#automation).
- **Approve first when containment has side effects to weigh.** `approvers` and `minRequiredApprovals` apply to every signal. Without `approvers`, a match contains the agent at once, which suits agents whose tools only read. Setting them is recommended for `guardDuty` and `alarms`, whose signals the agent does not produce itself: a misclassified finding or a misconfigured alarm is then a page to an approver rather than an outage. For an agent whose tools write data or run transactions, set `approvers`, and `minRequiredApprovals` for more than one, so a human decides whether to cut it off mid-operation. Synth fails when `minRequiredApprovals` exceeds the number of approvers.
- **Each match notifies the `alarms` topic**, when the top-level `alarms` block supplies one, through a delivery role per rule trusted only for that rule, with a message naming the denied call, the finding or the alarm. Approval requests send no notification of their own, so with `approvers` this is how approvers learn a containment is waiting; synth warns when there is no topic. An existing topic that is CMK-encrypted must let the delivery role use its key.
- **A failed start alarms.** With an alarms topic, a `FailedInvocations` alarm on each rule notifies it when EventBridge cannot start `contain`, for example because a permissions boundary or SCP refuses `ssm:StartAutomationExecution`.

To release a runtime with `autoContain`, turn off every rule that starts its `contain` runbook first, so the next matching event does not contain it again, and stop any `contain` run still waiting for approval. Then release as in the [Operator procedure](#operator-procedure) and put the rules back as they were. Each auto-contain rule's name is published under `eventbridge-rule/<rule>/name`: `autocontain-<runtime>` for denied calls, `autocontain-guardduty-<runtime>` for GuardDuty and `autocontain-alarm-<hash>-<runtime>` for each alarm. `aws events list-rule-names-by-target` on the `contain` runbook's `:$DEFAULT` target finds all of them on the default event bus, along with any rule a detection team pointed at the same target; add a rule on a custom bus, or one targeting another version of the runbook, by hand.

- **Restore with `put-rule`, not `enable-rule`.** `enable-rule` takes only the rule's name, and the API does not say which enabled state it restores. The denied-calls rule must come back as `ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS`: as plain `ENABLED` it silently stops matching denied read-only calls. `put-rule` replaces a rule's event pattern, state and description with what it is given and leaves its targets and tags alone, so the commands below save all three before disabling the rule. A rule that also has a `ScheduleExpression` or `RoleArn` (shown by `describe-rule`) needs those passed back too.
- **Leave rules that were already off.** A rule already `DISABLED` before the release is not touched, so the restore does not turn on a trigger someone switched off.
- **Deploys.** A deploy that changes a rule, or a drift-aware deploy, also puts it back to its template state, while one that leaves the rule unchanged does not. Keep the explicit restore either way, and remove the signal from the config until the cause is fixed if its rule must stay off across deploys.

```bash
# Every rule on the default event bus that starts contain's $DEFAULT version ($DOC is the contain
# runbook name, as above). Keep $SAVED until the rules are restored, which is hours later.
TARGET="arn:<partition>:ssm:<region>:<account>:automation-definition/$DOC:\$DEFAULT"
SAVED=./contain-triggers-<runtime>
mkdir -p "$SAVED"
for RULE in $(aws events list-rule-names-by-target --target-arn "$TARGET" --query RuleNames --output text); do
  STATE=$(aws events describe-rule --name "$RULE" --query State --output text)
  if [ "$STATE" = DISABLED ]; then continue; fi
  aws events describe-rule --name "$RULE" --query EventPattern --output text > "$SAVED/$RULE.pattern"
  aws events describe-rule --name "$RULE" --query "Description || ''" --output text > "$SAVED/$RULE.description"
  echo "$STATE" > "$SAVED/$RULE.state"
  aws events disable-rule --name "$RULE"
done

# Runs waiting for approval; stop each one
aws ssm describe-automation-executions \
  --filters Key=DocumentNamePrefix,Values="$DOC" Key=ExecutionStatus,Values=Waiting \
  --query "AutomationExecutionMetadataList[].AutomationExecutionId" --output text
aws ssm stop-automation-execution --automation-execution-id <id>

# After release: put back exactly the rules disabled above, with the state, pattern and description each had
for STATE_FILE in "$SAVED"/*.state; do
  if [ ! -e "$STATE_FILE" ]; then continue; fi
  RULE=$(basename "$STATE_FILE" .state)
  DESCRIPTION=$(cat "$SAVED/$RULE.description")
  aws events put-rule --name "$RULE" --state "$(cat "$STATE_FILE")" \
    --event-pattern "file://$SAVED/$RULE.pattern" ${DESCRIPTION:+--description "$DESCRIPTION"}
done
```

#### Permissions boundaries, SCPs and opting out

- **The automation roles need IAM write access.** MDAA applies `permissions_boundary_arn` to every role it creates, the automation roles included. If that boundary, or an SCP limiting IAM writes to approved roles, does not allow the contain role (`contain-automation-role-arn`) `iam:AttachRolePolicy`, `iam:TagRole` and `iam:ListAttachedRolePolicies` on the execution role, `bedrock-agentcore:StopRuntimeSession` on the runtime, `ssm:DescribeAutomationExecutions` and `ssm:GetAutomationExecution`, and the release role (`release-automation-role-arn`) `iam:DetachRolePolicy`, `iam:UntagRole` and `iam:GetRole` on the execution role, the stack deploys cleanly and the runbook fails with `AccessDenied` mid-incident. Exempt both, and test `contain` and `release` before you need them.
- **Managed-policy headroom.** A role holds 20 managed policies by default. The execution role already carries the module's policy plus any `policies[].policyArn` entries, and containment needs one more slot, so synth fails when there is none. If the account's quota was raised through Service Quotas (to at most 25), set the `@aws-mdaa/managedPoliciesPerRoleQuota` context value to the new quota at env level in `mdaa.yaml`. Set it only after the increase is approved: synth cannot check the account's real quota, and a wrong value moves the failure to `contain` mid-incident.
- **The deploy role needs SSM document permissions.** Every runtime stack creates two `AWS::SSM::Document`s. A CloudFormation execution role scoped down from `AdministratorAccess` must allow `ssm:CreateDocument`, `ssm:GetDocument`, `ssm:DescribeDocument`, `ssm:UpdateDocument`, `ssm:UpdateDocumentDefaultVersion`, `ssm:DeleteDocument`, `ssm:AddTagsToResource`, `ssm:RemoveTagsFromResource` and `ssm:ListTagsForResource`, or the upgrade deploy fails.
- **Reserved document name prefixes.** AWS reserves `aws`, `amazon` and `amzn` as SSM document name prefixes. Under default naming the runbook names start with the org, so an org such as `awsdemo` fails synth; set `containment.enabled: false` for such an org.
- **Referenced roles (`roleArn`).** The Deny attaches to the referenced role, so `contain` stops every user of that role, not only this runtime. MDAA cannot check headroom on a role it did not create, and synth warns that the check is skipped. The stack also gains automation roles that can attach the containment policy to, and tag, a role MDAA does not own, so tell the role's owner.
- **`containment.enabled: false`** creates none of the above, for two cases: a `roleArn` role whose owner contains it with their own tooling, and organizations that run incident response centrally and do not allow roles with IAM write permissions outside it.
- **Release before opting out, renaming or destroying.** Setting `containment.enabled: false`, renaming the runtime or changing the naming (the policy name cannot change in place), and `mdaa destroy` each delete the containment policy and both runbooks. IAM requires a managed policy to be detached from every role before it is deleted, and the policy's CloudFormation delete handler holds `iam:ListEntitiesForPolicy` and `iam:DetachRolePolicy` to do it, so expect the delete to release the role without the gate. If the delete fails instead, the role stays contained with no runbook left to release it. On `mdaa destroy` the policy goes before the runtime, so a live session gets its permissions back during teardown. Run `release` first.

---

## Inbound Authorization

A runtime uses either AWS IAM (SigV4) or JWT bearer tokens for inbound auth — never both. Omit `authorizerConfiguration` entirely and the runtime uses IAM, which is the default. Configure `customJwtAuthorizer` and it uses `CUSTOM_JWT`.

On the JWT path, exactly one of two fields names the identity provider. They differ only in **who provisions it**:

| Field          | Who creates the IdP | When to use                                                          |
| -------------- | ------------------- | -------------------------------------------------------------------- |
| `discoveryUrl` | You                 | You already run an OIDC-compliant IdP (Cognito, Okta, Entra ID, ...) |
| `cognito`      | MDAA                | You want an IdP deployed and configured alongside the runtime        |

Specifying both fails at synth; so does specifying neither.

### Bring your own IdP: `discoveryUrl`

MDAA creates no Cognito resources and passes your values through. Set `allowedAudience` (the `aud` claim: ID tokens, or access tokens from IdPs that set `aud`) and/or `allowedClients` (the `client_id` claim, for example Cognito access tokens) alongside `discoveryUrl`, or synth fails: AgentCore requires at least one claim restriction.

```yaml
authorizerConfiguration:
  customJwtAuthorizer:
    discoveryUrl: 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_ABC123/.well-known/openid-configuration'
    allowedAudience:
      - 'my-existing-client-id'
```

### MDAA-managed IdP: `cognito`

`cognito: {}` accepts every default. MDAA composes the OIDC discovery URL from the created pool and adds the created app client to `allowedAudience`, so you supply neither:

```yaml
authorizerConfiguration:
  customJwtAuthorizer:
    cognito: {}
```

Defaults applied to the pool and client:

| Setting          | Default                                                | Why                                                                                               |
| ---------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Feature plan     | `PLUS` with threat protection `ENFORCED`               | Cognito acts on detected risk rather than only recording it                                       |
| Password policy  | 8+ chars, upper/lower/digit/symbol                     | CDK-nag `AwsSolutions-COG1`                                                                       |
| User creation    | Administrators only                                    | A runtime's callers are provisioned deliberately                                                  |
| Account recovery | Email only                                             | SMS recovery is vulnerable to SIM-swap                                                            |
| MFA              | `required` (TOTP)                                      | Compliance-clean by default; see [MFA enrolment](#mfa-enrolment) before deploying                 |
| Token validity   | 15 minutes (ID and access)                             | AgentCore guidance for agentic workloads; Cognito's own default is 60 minutes                     |
| Refresh token    | 1 day                                                  | Cognito's 30-day default would let a leaked refresh token mint access tokens for a month          |
| Auth flows       | SRP always; plaintext password only without `hostedUi` | `USER_PASSWORD_AUTH` sends the password itself, so it is enabled only where no alternative exists |
| Client secret    | None                                                   | The caller authenticates as a user, so a shared secret binds no identity                          |
| OAuth            | Disabled unless `hostedUi` is configured               | Avoids CDK's implicit grant and `https://example.com` callback defaults                           |
| Removal policy   | `retain`, with deletion protection                     | A wrongly destroyed identity store loses every user record irrecoverably                          |

Token validity is configurable from 5 to 60 minutes via `idTokenValidityMinutes`. That range is an MDAA policy choice — Cognito itself permits 5 minutes to 1 day, and the 60-minute cap keeps this module from being configured less securely than an unconfigured pool.

Each branch has its own sample config, because they are mutually exclusive and cannot be combined in one file:

**Federation requires `hostedUi`.** Cognito signs federated users in only through the hosted-UI Login and Authorize endpoints — never `InitiateAuth` — so `cognito.federation` without `cognito.hostedUi` is rejected at synth rather than deploying an identity provider no caller could reach.

| Config                                                                                      | Demonstrates                                      |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| [sample-config-cognito.yaml](sample_configs/sample-config-cognito.yaml)                     | Pool defaults, hosted UI, and SAML federation     |
| [sample-config-cognito-hosted-ui.yaml](sample_configs/sample-config-cognito-hosted-ui.yaml) | Hosted-UI authorization code grant, no federation |
| [sample-config-cognito-oidc.yaml](sample_configs/sample-config-cognito-oidc.yaml)           | OIDC enterprise federation                        |

### MFA enrolment

**Read this before deploying with the default `mfa: required`.** TOTP from an authenticator app is the only second factor this pool enables, and Cognito requires every user to register one before they can obtain their first token. Who drives that registration depends on your configuration — and one case cannot do it at all:

| Your callers                                   | Configure                      | Who enrols the user                                                 |
| ---------------------------------------------- | ------------------------------ | ------------------------------------------------------------------- |
| People signing in through a browser            | `hostedUi` (any `mfa`)         | Cognito's managed login prompts for MFA setup and shows the QR code |
| People signing in through your own UI          | `mfa: required`, no `hostedUi` | **Your application** — see the flow below                           |
| A service, job, or agent with no human present | `mfa: optional`                | Nobody. MFA does not apply                                          |

If you configure `hostedUi`, you have nothing further to do: MDAA creates the hosted-UI domain and a managed-login branding style, and managed login then prompts each user through TOTP registration. (The branding style is required — Cognito activates managed login only for a client that has one, and assigns a default solely through the console, not the API.) Otherwise your application implements it, which is four calls threading a session through:

1. `InitiateAuth` (`USER_PASSWORD_AUTH`) returns an **`MFA_SETUP`** challenge instead of tokens
2. `AssociateSoftwareToken`, authorized with the challenge `Session`, returns the shared secret
3. Present that secret to the user as a QR code; they scan it into an authenticator app and enter the generated code, which you confirm with `VerifySoftwareToken`
4. `RespondToAuthChallenge` with `ChallengeName: MFA_SETUP` and the verified session completes sign-in

On every subsequent sign-in the user gets a `SOFTWARE_TOKEN_MFA` challenge and supplies a fresh code. This is ordinary application code for any app enforcing MFA — Amplify's `setUpTOTP` and `confirmSignIn` wrap the same sequence — and you would write it regardless of who provisioned the pool. It is called out here because a deployment that does not expect it will find that **users simply cannot authenticate**, and the failure surfaces as an unexpected challenge response rather than an error mentioning MFA. MDAA emits a synth warning (`cognitoRequiredMfaWithoutHostedUi`) for this combination.

**Set `mfa: optional` when no human is present to enrol.** A service caller authenticating with `USER_PASSWORD_AUTH` cannot register an authenticator, and storing a TOTP seed beside the password would make the "second" factor a second copy of the first — so MFA is not weakened by this setting, it is inapplicable. That pool carries documented CDK-nag suppressions for the MFA rules; a pool left on the default carries none.

### Callers present the ID token

Cognito puts the app client ID in the **ID token's `aud`** claim but in the **access token's `client_id`** claim. AgentCore validates every claim filter that is configured, so setting `allowedAudience` and `allowedClients` together requires a token to satisfy both — which no Cognito token does.

MDAA therefore populates `allowedAudience` on the `cognito` path, never sets `allowedClients`, and **rejects a config that combines the two at synth** rather than deploying a pool that refuses every caller. **Access-token callers are not supported on this path**; use `discoveryUrl` with a hand-configured `allowedClients` for those. This is also why `idTokenValidityMinutes` is the security-relevant knob.

Tokens must carry user context: AgentCore Identity binds on `iss`+`sub` throughout, so tokens minted from one shared client with no user context collapse every caller into a single identity and reuse the same Token Vault credentials across users. A user-context token from this pool has `sub` populated.

### Session-to-user binding

Everything above establishes _who the caller is_. It does not establish _which session they may use_ — **AgentCore does not check that a caller owns the session it names.** Runtime validates the token's signature, issuer, and configured claim filters, and stops there. So a caller holding a valid JWT and another user's `runtimeSessionId` is admitted:

| Request element                               | Value                                           | Runtime's check                    |
| --------------------------------------------- | ----------------------------------------------- | ---------------------------------- |
| `Authorization`                               | User A's valid token                            | Signature and claims verified ✓    |
| `X-Amzn-Bedrock-AgentCore-Runtime-Session-Id` | User B's session ID                             | **Not compared against the token** |
| Outcome                                       | Accepted — user A resumes user B's conversation |                                    |

This is deliberate, and documented as your responsibility:

> AgentCore does not enforce session-to-user mappings - your client backend should maintain the relationship between users and their session IDs. Additionally, your client backend should implement logic for user to session lifecycle management like maximum number of sessions per user.
>
> — [Use isolated sessions for agents](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-sessions.html)

[Security best practices for AgentCore Runtime](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-security-best-practices.html) lists session-to-user mapping enforcement under **Your responsibilities** in the shared responsibility model. Treat it as durable: no public AWS source indicates native enforcement is planned.

**Where the check runs.** Two options, and they cost differently:

|                                                  | MDAA configuration needed                                              | Agent code needed                                                                      |
| ------------------------------------------------ | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| **Your client backend** — the documented pattern | None                                                                   | None                                                                                   |
| **Inside the agent** — optional defence in depth | `requestHeaderConfiguration.requestHeaderAllowlist: ['Authorization']` | Entrypoint signature `def invoke(payload, context)`, reading `context.request_headers` |

The agent-side option needs **both**, and neither is a default: without the allowlist the inbound JWT never reaches the container, and without the second entrypoint parameter the agent cannot read request headers. See [Propagate a JWT token to AgentCore Runtime](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-oauth.html). Runtime has already validated the signature by then, so the agent decodes the claims without re-verifying them.

**The pattern:**

1. Generate session IDs that are unguessable and **at least 33 characters** — the documented minimum. Use the hyphenated UUID v4 string (`str(uuid.uuid4())`, 36 chars); `uuid.uuid4().hex` is only 32 characters and is rejected at invoke time.
2. Persist the `runtimeSessionId` → `userId` mapping in a backend store; DynamoDB is a natural fit.
3. On every invocation, confirm the caller's `sub` matches the recorded owner.
4. Reject a mismatch with 403.
5. Cap concurrent sessions per user — 5 is a reasonable starting point.
6. Remove mappings on sign-out and when a session idles out.

**Registration has to be a conditional write.** A read-then-write is a race in which two concurrent first invocations both find no owner and both claim the session, and it also lets anyone who learns a session ID before its first use pre-claim it.

```python
def claim_or_verify_session(jwt_claims: dict, session_id: str) -> bool:
    """True if the caller owns this session. Safe under concurrent first invocations."""
    user_id = jwt_claims["sub"]
    try:
        # Succeeds only if nobody has claimed this session yet.
        table.put_item(
            Item={"session_id": session_id, "user_id": user_id},
            ConditionExpression="attribute_not_exists(session_id)",
        )
        return True
    except table.meta.client.exceptions.ConditionalCheckFailedException:
        # Already claimed — the caller must be the recorded owner.
        existing = table.get_item(Key={"session_id": session_id}, ConsistentRead=True)
        return existing.get("Item", {}).get("user_id") == user_id
```

### Restricting SigV4 callers: `resourcePolicy`

On the SigV4 path, a caller is authorized by its own identity policy, so any role in the account granted `InvokeAgentRuntime` on `runtime/*` can invoke every runtime. `networkConfiguration.vpcEndpoint.endpointPolicy.allowPrincipals` narrows that only for an endpoint MDAA creates. When the `bedrock-agentcore` endpoint belongs to someone else (AWS Landing Zone Accelerator, a central networking team, a shared endpoints VPC), principal restriction lives in the runtime's own resource policy: set `resourcePolicy.allowPrincipals` to the roles that may invoke it. It is the recommended setting for any SigV4 runtime driven by a known set of callers, such as one orchestrator or pipeline role, whoever owns the endpoint.

```yaml
resourcePolicy:
  allowPrincipals:
    - id: generated-role-id:agent-invoker # a role a roles module generates
    - arn: arn:{{partition}}:iam::{{account}}:role/agent-responder
```

Each entry is an MDAA role reference (`arn`, `name`, `id`, or `id: generated-role-id:<name>`), which MDAA resolves to the role's ARN.

MDAA then renders:

- **On the runtime**, an Allow naming the listed principals (`AllowVpcOnly` with `enforceVpcOnly`, `AllowListedPrincipals` without it) and a `DenyUnlistedPrincipals` statement refusing every invoke action (`InvokeAgentRuntime*`) when `aws:PrincipalArn` is not on the list. An identity-policy grant elsewhere cannot widen the list.
- **On each runtime endpoint** (DEFAULT, plus the named `runtimeEndpoint` when configured), an Allow naming the listed principals. AgentCore authorizes every invocation against the endpoint as well as the runtime, so without it a listed role would still need its own identity grant on `<runtime ARN>/runtime-endpoint/*`. With it, a listed role needs no AgentCore grant in its identity policy.

Both Allows grant `InvokeAgentRuntime` and `InvokeAgentRuntimeWithWebSocketStream` only. Naming a caller does not hand it command execution, an interactive shell into a live session, or user-id delegation; a listed role that needs those (a break-glass role, say) brings its own identity grant on the runtime and its endpoints.

Before setting it:

- **No other role can invoke, including operators.** The Deny reaches operator and break-glass roles too, whatever their identity policies grant. List any role that must still invoke the runtime. The Deny covers invocation (`InvokeAgentRuntime*`) only: other runtime actions, such as `StopRuntimeSession` and `GetAgentCard`, stay governed by each caller's identity policy, so the `contain` runbook can still stop sessions.
- **A permissions boundary still applies.** IAM caps a resource-policy grant to a role ARN by the role's permissions boundary and any session policy. If `permissions_boundary_arn` is set, the boundary on a listed role must allow `InvokeAgentRuntime` and `InvokeAgentRuntimeWithWebSocketStream` on the runtime and its endpoints.
- **Name roles exactly, not sessions.** For an assumed-role session `aws:PrincipalArn` carries the role ARN (`arn:<partition>:iam::<account>:role/<path><name>`), so an `arn` that is an `arn:...:sts::...:assumed-role/...` session ARN never matches, and one that differs in case or path never matches the Deny's exemption, so that role is denied. Synth rejects session ARNs, wildcards and any `arn` that is not an IAM role ARN. A `name` or `id` is resolved to the exact ARN for you.
- **Use `generated-role-id:` for generated roles, and deploy those roles first.** MDAA-generated role names carry a hash suffix, so reference a generated role as `id: generated-role-id:<name>` rather than writing its name, from a roles module that deploys before the runtime.
- **A role in another account must be listed by `arn`, and is granted cross-account invocation.** A `name` or `id`, including `generated-role-id:`, is looked up in the deploying account, so it can never name another account's role. Both the runtime and its endpoints name the role, which is what AgentCore requires for a cross-account caller. Its own account must still grant it `InvokeAgentRuntime` in its identity policy, since a cross-account call needs both sides.
- **SigV4 only.** OAuth/JWT callers carry no `aws:PrincipalArn`, so the Deny would refuse every one of them. Setting `resourcePolicy` together with `authorizerConfiguration` fails at synth. On the JWT path, `enforceVpcOnly` and the authorizer's audience and client checks are the perimeter.
- **AWS services acting on a caller's behalf are exempt** from the Deny (`BoolIfExists aws:ViaAWSService: false`), as they are from the VPC Denies. A request an AWS service forwards with the caller's own credentials therefore skips the Deny, and an unlisted caller's identity grant can authorize it.

### Operational notes

- **The pool is retained by default** and carries Cognito deletion protection, so deleting the stack leaves it behind. Set `removalPolicy: destroy` for ephemeral deployments that should tear down cleanly — that deletes the pool and every user record in it.
- **Cognito domain prefixes are globally unique per region.** The naming-derived default for `hostedUi` can collide with another account's pool; if deployment reports the domain already exists, set `cognitoDomainPrefix` explicitly.
- **The pool and runtime deploy in one stack.** This is required, not merely convenient: the runtime validates the discovery URL at synth time, and a CloudFormation dynamic reference (`{{resolve:ssm:...}}`) does not match the required pattern — so publishing the URL to SSM for a separate stack to reference back cannot work. An unresolved CDK token does match.

---

## Session Lifecycle and Token Expiry

Four separate limits bound a long-running agent. Readers routinely conflate them, and **three default to 15 minutes while being unrelated mechanisms with different failure modes** — merging them leads to wrong conclusions about all of them.

| Limit                                              | What it bounds                                              | Where it comes from                                                                                                              | Default     |
| -------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `min(inbound token remaining TTL, WAT TTL)`        | A single invocation                                         | WAT TTL is fixed by the service; the inbound half is [`idTokenValidityMinutes`](#mdaa-managed-idp-cognito) on the `cognito` path | 15 min each |
| Request timeout (service quota)                    | A single synchronous invocation                             | AgentCore service quota — not adjustable by any means                                                                            | 15 min      |
| `lifecycleConfiguration.idleRuntimeSessionTimeout` | The gap between invocations before the microVM is torn down | MDAA config, 60–28800 seconds                                                                                                    | 15 min      |
| `lifecycleConfiguration.maxLifetime`               | The whole session compute lifecycle                         | MDAA config, 60–28800 seconds                                                                                                    | 8 hours     |

The [request timeout](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/bedrock-agentcore-limits.html) is the one limit you cannot raise, and for a synchronous invocation it — not the WAT TTL — is the documented ceiling. It applies to synchronous requests only: streaming connections may run 60 minutes and asynchronous jobs 8 hours, and in both of those the WAT TTL binds first instead.

The `min(inbound token remaining TTL, WAT TTL)` bound is a design assumption rather than documented behaviour — public docs do not state that an in-flight invocation is truncated when the inbound token's `exp` passes. Size tokens as if it were, but do not rely on it as an enforcement mechanism.

`lifecycleConfiguration` is optional — omit it and the AgentCore defaults above apply. See [SCHEMA.md](SCHEMA.md#lifecycleConfiguration) for the property reference.

### Workload access tokens

A **workload access token (WAT)** is AgentCore-specific rather than an industry concept, so it is worth stating plainly. Runtime mints one by exchanging your inbound IdP JWT (via `GetWorkloadAccessTokenForJWT`), binding agent identity to user identity from the token's `iss` and `sub` claims, and delivers it to your container in the `WorkloadAccessToken` payload header. Its only use is calling first-party AgentCore Identity services such as the Token Vault and credential providers — per public docs, workload access tokens "are exclusively for accessing AWS first-party AgentCore services and cannot be used for external services."

**Its TTL is 15 minutes and fixed.** The developer guide states the figure directly — the WAT is "short-lived (15-minute TTL), cryptographically signed by the AgentCore Identity service, and opaque to all participants" ([Policy sessions and identity propagation](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/policy-session-based-temporal.html)) — and no AgentCore API exposes it for configuration. The preventive design advice below holds regardless.

**Expiry surfaces as a misleading error.** A call to `GetResourceOauth2Token` fails with:

```
AccessDeniedException: Token has expired. Please generate a new token.
```

This refers to **the WAT authenticating that call**, not to the OAuth2 token being retrieved. Reading it as an expired third-party credential is an easy and costly detour.

> **Not the same string as the `AccessDenied` CloudTrail value.** [EventBridge Alerting](#eventbridge-alerting) warns at length that CloudTrail records IAM denials as `AccessDenied` and never as `AccessDeniedException`. Both are correct and they describe different layers: `AccessDeniedException` is the SDK error your agent code catches, `AccessDenied` is the normalised value in a CloudTrail record. Catch the former in code; never put it in `errorCodes`.

### Handling expiry: client re-invocation

This is the supported path for this module:

1. The agent catches `AccessDeniedException: Token has expired`
2. It stops work and returns the condition to the client
3. The client re-invokes with the **same session ID** and a currently-valid JWT
4. Runtime injects a fresh WAT
5. The agent resumes

**Step 5 carries a precondition, and it is the pattern's real failure mode.** Session context survives re-invocation only while the session is still alive. Public docs state the microVM is terminated after `idleRuntimeSessionTimeout` or `maxLifetime`, and that "any data stored in memory or written to disk persists only for the compute lifecycle." So if the re-invoke round trip — including any human re-authentication — outlasts the idle timeout, in-memory state is gone. Two consequences:

- Size `idleRuntimeSessionTimeout` against expected re-invoke latency, not only against cost
- Durable filesystem state requires configured session storage, and structured state belongs in AgentCore Memory. Neither is present by default

**In-process re-minting is not available to this module.** A pattern circulates in which the agent catches the exception and calls `GetWorkloadAccessTokenForJWT` from inside its own code. For Runtime-managed agents such as the ones this module deploys, the developer guide rules that out:

> **Security by design** – Runtime-managed agent identities cannot retrieve workload access tokens directly, preventing token extraction and misuse
>
> — [Get workload access token](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/get-workload-access-token.html)

The same page gives the error for this case: _"WorkloadIdentity is linked to a service and cannot retrieve an access token by the caller."_ MDAA runtimes have service-created workload identities, so in-process re-minting most likely applies only to self-hosted agents. The execution role does grant all three `GetWorkloadAccessToken*` actions, but IAM permission is not the binding constraint here — the service-managed-identity restriction is.

### Designing within the window

These recommendations hold regardless of the open questions below:

- Size the inbound JWT TTL to exceed your longest expected invocation
- Break long tasks into sub-tasks, each comfortably under the **WAT TTL** — that is the 15-minute limit at issue here, not the idle timeout
- Pre-fetch every credential the agent needs early in execution
- Move work that may exceed the window into an async workflow

**Two behaviours are not specified.** Design so that neither answer matters, rather than assuming one:

- Whether Runtime re-mints the WAT mid-invocation or injects it once per invocation. Public docs say only that generation happens "when an agent is invoked", and a practitioner reading the WAT fresh on every use — no caching — reports expiry _within_ a single invocation.
- Whether a Runtime-managed identity can re-mint at all. The restriction quoted above suggests not.

---

## Bedrock Guardrail

Set `guardrail` to put the agent's model calls behind a Bedrock Guardrail. MDAA:

- Passes the guardrail to the container as `BEDROCK_GUARDRAIL_IDENTIFIER` (the unversioned guardrail ARN) and `BEDROCK_GUARDRAIL_VERSION`. Setting either name in `environmentVariables` as well fails synth.
- Grants the execution role `bedrock:ApplyGuardrail` on the guardrail, and with `kmsKeyArn`, `kms:Decrypt` and `kms:DescribeKey` on the guardrail's key only through Bedrock in this Region. Every guardrail the `bedrock-builder` module creates is encrypted with that module's key, and model calls through it fail without this grant. The module publishes the key it creates as `kms/arn`; a module that sets its own `kmsKeyArn` publishes none, so reference that key instead.
- With `crossRegionProfileId`, also grants `bedrock:ApplyGuardrail` on that guardrail profile in every Region, which a Standard-tier guardrail needs. Reference the `guardrail/<name>/profile-id` parameter a Standard-tier `bedrock-builder` guardrail publishes rather than copying the id. The value is read when this module deploys, so redeploy it after the guardrail's tier or profile changes.
- Unless `enforce` is `false`, adds `DenyModelCallsWithoutGuardrail` to the execution role: an explicit Deny on `bedrock:InvokeModel` and `bedrock:InvokeModelWithResponseStream`, which also govern Converse and ConverseStream, unless the request's `bedrock:GuardrailIdentifier` is this guardrail and version. A call naming no guardrail, another guardrail, or another version of this one is denied.

The agent still passes the guardrail on every model call. With Strands, for example:

```python
import os

from strands.models import BedrockModel

model = BedrockModel(
    # BEDROCK_MODEL_ID is your own environmentVariables entry; MDAA does not set it.
    model_id=os.environ["BEDROCK_MODEL_ID"],
    guardrail_id=os.environ["BEDROCK_GUARDRAIL_IDENTIFIER"],
    guardrail_version=os.environ["BEDROCK_GUARDRAIL_VERSION"],
)
```

The Deny is what makes skipping the guardrail fail: without it the guardrail is advisory, and agent code, or model-generated code calling Bedrock with the role's credentials, can call a model without it.

### Referencing a guardrail from `bedrock-builder`

**The guardrail must be deployed in an earlier domain than this module.** Within a domain, MDAA deploys modules in stages: this module is in stage 1 and `bedrock-builder` in stage 2, so on a first deploy a runtime cannot resolve the SSM parameters of a guardrail in its own domain. A single MDAA deploy runs domains in order, so reference a guardrail from an earlier one with `ssm-org:`. Separate pipelines, or deploys limited with a domain filter, are not ordered for you: make sure the guardrail's deploy has run first.

```yaml
guardrail:
  guardrailArn: ssm-org:/<guardrail domain>/<bedrock-builder module>/guardrail/<guardrail name>/arn
  version: ssm-org:/<guardrail domain>/<bedrock-builder module>/guardrail/<guardrail name>/version
  # The key the module creates; with its own kmsKeyArn, reference that key instead
  kmsKeyArn: ssm-org:/<guardrail domain>/<bedrock-builder module>/kms/arn
  # Standard-tier guardrails only
  crossRegionProfileId: ssm-org:/<guardrail domain>/<bedrock-builder module>/guardrail/<guardrail name>/profile-id
```

`version` is published only when the guardrail sets `versionPublishing`. Prefer it to `DRAFT`, which is mutable: anyone allowed to update the guardrail changes what the agent is filtered by. Write `DRAFT` literally when you do use it, because MDAA treats every other value, including an SSM reference, as a version number.

**Changing the guardrail.** The version is read when this module deploys, so a new guardrail version reaches the agent when this module redeploys, not when `bedrock-builder` does. Set `versionPublishing.retainVersions: true` on a guardrail a runtime consumes: otherwise `bedrock-builder` deletes the version the runtime still names, and every model call fails until the runtime redeploys.

**Runtime versions.** A deploy that adds `guardrail` or changes its version creates a new runtime version with the new container variables, but the Deny is on the execution role, which every runtime version shares, so it applies to all of them at once. Until they move to the new version:

- Sessions started before the deploy keep the old variables, and their model calls are denied.
- An endpoint pinned with `runtimeEndpoint.agentRuntimeVersion` stays on its version, and is denied if that version predates the change. MDAA warns at synth when `enforce` is on and the endpoint is pinned.

To change the guardrail without that window, deploy with `enforce: false` first, wait for sessions on the old runtime version to end and move pinned endpoints to the new version, then deploy again with `enforce` on.

### Before relying on enforcement

- **It fails closed.** A wrong guardrail or version denies every model call, so the agent stops answering rather than answering unfiltered. After deploying, check both directions: a call naming the guardrail succeeds, and one without it is denied with `AccessDeniedException`.
- **Some Bedrock APIs break.** Do not call `RetrieveAndGenerate`, `InvokeAgent` or `InvokeInlineAgent` from an agent with `enforce` on: some of the model calls they make on the role's behalf carry no guardrail, so they are denied even when the request names one. Use `Retrieve` and pass the results to the agent's own guarded model call instead.
- **Direct embedding calls fail.** The Deny covers every `InvokeModel` call, including calls to embedding models, and Bedrock does not apply a guardrail to an embedding model. So with `enforce` on, an embedding call naming no guardrail is denied, and one naming the guardrail is rejected with `ValidationException: Guardrail is not supported with the chosen model`. Get embeddings another way, such as a knowledge base `Retrieve`, or set `enforce: false` for an agent that must call an embedding model itself.
- **It needs a role this module creates.** With `roleArn`, `enforce` fails synth. Set `enforce: false` to pass the guardrail to the container only, and grant the role `bedrock:ApplyGuardrail`, `kms:Decrypt` and the Deny yourself; MDAA warns at synth that it attached none of them.
- **Input tags are not covered.** A caller can exclude parts of its prompt from evaluation with guardrail input tags, and IAM cannot prevent that; the guardrail is still applied to the whole response. See [Enforce the use of specific guardrails](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-permissions-id.html).

---

## AWS Service Endpoints

The following VPC endpoints may be required if public AWS service endpoint connectivity is unavailable (e.g., private subnets without NAT gateway, firewalled environments, or PrivateLink-only architectures):

| AWS Service         | Endpoint Service Name                      | Type      |
| ------------------- | ------------------------------------------ | --------- |
| Bedrock AgentCore   | `com.amazonaws.{region}.bedrock-agentcore` | Interface |
| Bedrock Runtime     | `com.amazonaws.{region}.bedrock-runtime`   | Interface |
| ECR API             | `com.amazonaws.{region}.ecr.api`           | Interface |
| ECR Docker          | `com.amazonaws.{region}.ecr.dkr`           | Interface |
| CloudWatch Logs     | `com.amazonaws.{region}.logs`              | Interface |
| SSM Parameter Store | `com.amazonaws.{region}.ssm`               | Interface |
| STS                 | `com.amazonaws.{region}.sts`               | Interface |
| S3                  | `com.amazonaws.{region}.s3`                | Gateway   |
| X-Ray               | `com.amazonaws.{region}.xray`              | Interface |

> **Note:** The AgentCore endpoint service name is `bedrock-agentcore` — not `bedrock-agent-runtime` (the older Bedrock Agents endpoint) or `bedrock-runtime` (foundation model invocation). Using the wrong service name is the most common AgentCore VPC configuration mistake and results in DNS resolution failures or timeouts when invoking the runtime. The single `bedrock-agentcore` endpoint serves AgentCore Runtime, Tools, Memory, and Identity.

### MDAA-Managed VPC Endpoint Creation

Rather than creating the AgentCore VPC endpoint manually, this module can create and manage it by configuring `networkConfiguration.vpcEndpoint` (presence of the block opts in; an empty block `{}` accepts all defaults). MDAA provisions the endpoint with secure defaults:

- Correct service name (`com.amazonaws.{region}.bedrock-agentcore`) with **Private DNS enabled**, so the default regional endpoint resolves privately with no code changes
- A dedicated endpoint security group allowing inbound HTTPS (443) **only from the runtime's application security groups** — not the entire VPC CIDR
- An endpoint policy restricted to AgentCore invoke actions; principals default to `*` (required for OAuth/JWT callers, which have no IAM identity visible to endpoint policies) or can be restricted to specific IAM principal ARNs via `endpointPolicy.allowPrincipals`
- Optionally, supporting interface endpoints for private subnets (`createSupportingEndpoints: true` adds ECR API, ECR Docker, STS, and CloudWatch Logs — those four only, so validate your runtime's own egress before removing a NAT gateway)

The endpoint ID is published to SSM Parameter Store for cross-module reference.

**Relationship to `enforceVpcOnly`:** the resource-based policy created by `enforceVpcOnly` conditions on `aws:SourceVpc`, which is only present on requests arriving through a VPC endpoint. Without a `bedrock-agentcore` endpoint in the VPC, an `enforceVpcOnly` runtime cannot be invoked at all. If you enable `enforceVpcOnly` without configuring `vpcEndpoint`, MDAA emits a synth-time warning reminding you that an endpoint must exist.

**Do not point `createSupportingEndpoints` at a VPC that also holds a Bedrock Builder harness VPC endpoint set.** This module provisions its supporting endpoints per runtime, while harness endpoints are owned once per VPC by the `bedrock-builder` module's `vpcEndpoints` map. Both cover ECR API, ECR Docker, STS and CloudWatch Logs, and only one Private DNS endpoint per service per VPC is allowed, so the second one to deploy fails mid-deploy on the duplicate. Until runtimes move under the same orchestration, keep the two out of the same VPC, or set `createSupportingEndpoints: false` here and let the harness set serve both.

**If your VPC already has a `bedrock-agentcore` endpoint** (e.g., created by AWS Landing Zone Accelerator or a central networking team), omit the `vpcEndpoint` block entirely — the existing endpoint serves the traffic, and MDAA does not need to know about it. Its endpoint policy is not MDAA's to set, so restrict SigV4 callers with [`resourcePolicy.allowPrincipals`](#restricting-sigv4-callers-resourcepolicy) instead. Only one endpoint with Private DNS is allowed per service per VPC; a second one will fail to deploy. For the same reason, if multiple runtime module deployments share a VPC, only one of them should configure `vpcEndpoint`. Note that an MDAA-created endpoint is owned by that module's CloudFormation stack and is removed when the stack is destroyed, so create it from whichever deployment you consider the network owner in that VPC.

---

## Configuration

### MDAA Config

Add the following snippet to your mdaa.yaml under the `modules:` section of a domain/env in order to use this module:

```yaml
bedrock-agentcore-runtime: # Module Name can be customized
  module_path: '@aws-mdaa/bedrock-agentcore-runtime' # Must match module NPM package name
  module_configs:
    - ./bedrock-agentcore-runtime.yaml # Filename/path can be customized
```

### Module Config Samples and Variants

Copy the contents of the relevant sample config below into the `./bedrock-agentcore-runtime.yaml` file referenced in the MDAA config snippet above.

#### Minimal Configuration

Contains only required properties for deploying an agent runtime with a pre-built container image and VPC networking. Start here for a quick proof-of-concept runtime using an existing ECR image.

[sample-config-minimal.yaml](sample_configs/sample-config-minimal.yaml)

```yaml
# Contents available via above link
--8<-- "target/docs/packages/apps/ai/bedrock-agentcore-runtime-app/sample_configs/sample-config-minimal.yaml"
```

#### Comprehensive Configuration (Pre-built Container Image)

Deploys an agent runtime using a pre-built ECR container image with VPC networking, JWT authentication, IAM policies, header forwarding, lifecycle management, CloudWatch alarms, and the containment opt-out for a referenced execution role whose owner contains it with their own tooling. Start here when evaluating all available options for securing and managing a production AgentCore runtime.

[sample-config-comprehensive.yaml](sample_configs/sample-config-comprehensive.yaml)

```yaml
# Contents available via above link
--8<-- "target/docs/packages/apps/ai/bedrock-agentcore-runtime-app/sample_configs/sample-config-comprehensive.yaml"
```

#### Model-Scoped Permissions Variant

Restricts the execution role's Bedrock model invocation permissions to specific model ARNs. Choose this variant when you need least-privilege access — for example, limiting agents to specific models for cost control, compliance, or blast radius reduction.

[sample-config-model-scoped.yaml](sample_configs/sample-config-model-scoped.yaml)

```yaml
# Contents available via above link
--8<-- "target/docs/packages/apps/ai/bedrock-agentcore-runtime-app/sample_configs/sample-config-model-scoped.yaml"
```

#### Bedrock Guardrail Variant

Puts the agent's model calls behind a Bedrock Guardrail from a `bedrock-builder` module in an earlier domain, and makes it mandatory: the execution role is denied any `InvokeModel` or `InvokeModelWithResponseStream` call that does not name the guardrail's published version. Also shows an inline `policies` statement carrying IAM conditions, since this variant creates the execution role and so attaches `policies`, unlike the comprehensive configuration's referenced role. Choose this variant when agent code must not be able to call a model without the guardrail (see [Bedrock Guardrail](#bedrock-guardrail)).

[sample-config-guardrail.yaml](sample_configs/sample-config-guardrail.yaml)

```yaml
# Contents available via above link
--8<-- "target/docs/packages/apps/ai/bedrock-agentcore-runtime-app/sample_configs/sample-config-guardrail.yaml"
```

#### Local Code Path Variant

Builds the container image from a local Dockerfile instead of referencing a pre-built ECR image. Choose this variant when developing custom agent runtimes from source code and you want CDK to build and push the image at deploy time. Also demonstrates the alternative `jwtAuthorizer` (vs `customJwtAuthorizer` in the comprehensive config).

[sample-config-codepath.yaml](sample_configs/sample-config-codepath.yaml)

```yaml
# Contents available via above link
--8<-- "target/docs/packages/apps/ai/bedrock-agentcore-runtime-app/sample_configs/sample-config-codepath.yaml"
```

#### VPC-Only Enforcement Variant

Restricts runtime invocations to traffic originating from the configured VPC using a resource-based policy, and creates the AgentCore interface VPC endpoint that provides the private invocation path. Choose this variant when JWT/OAuth callers must be restricted to VPC-only access — SCPs and VPC endpoint policies cannot restrict non-IAM principals, so a resource-based policy with an `aws:SourceVpc` condition is required. The VPC endpoint is what produces that `aws:SourceVpc` request context, so the two features pair naturally (see [AWS Service Endpoints](#aws-service-endpoints)).

The policy's Allow grants only `InvokeAgentRuntime` and `InvokeAgentRuntimeWithWebSocketStream`, to any principal in the VPC. Its two Denies cover every `bedrock-agentcore:InvokeAgentRuntime*` action, so all of them, including the command, shell and `*ForUser` actions, work only from inside the configured `networkConfiguration.vpcId`. Both Denies exempt requests that AWS services make on the caller's behalf (`aws:ViaAWSService`), which do not pass through your VPC endpoint. A caller that needs `InvokeAgentRuntimeCommand`, `InvokeAgentRuntimeCommandShell` or a `*ForUser` action must hold its own identity-policy grant, such as a dedicated break-glass role.

This variant does not set the `resourcePolicy` property. To restrict which IAM roles may invoke a SigV4 runtime, see the [Invoke Principals Variant](#invoke-principals-variant).

[sample-config-resource-policy.yaml](sample_configs/sample-config-resource-policy.yaml)

```yaml
# Contents available via above link
--8<-- "target/docs/packages/apps/ai/bedrock-agentcore-runtime-app/sample_configs/sample-config-resource-policy.yaml"
```

#### Invoke Principals Variant

Restricts a SigV4 runtime to the IAM roles listed in `resourcePolicy.allowPrincipals`, behind a `bedrock-agentcore` VPC endpoint that MDAA does not create. Choose this variant when one orchestrator or pipeline role should invoke the runtime and the endpoint belongs to a landing zone or a central networking team (see [Restricting SigV4 callers](#restricting-sigv4-callers-resourcepolicy)).

[sample-config-invoke-principals.yaml](sample_configs/sample-config-invoke-principals.yaml)

```yaml
# Contents available via above link
--8<-- "target/docs/packages/apps/ai/bedrock-agentcore-runtime-app/sample_configs/sample-config-invoke-principals.yaml"
```

#### MDAA-Managed Cognito Variant

Has MDAA create and configure the Cognito user pool that issues the runtime's JWTs, rather than requiring a pre-existing identity provider. Choose this variant when you have no OIDC-compliant IdP to point at, or want one deployed with agentic-workload security defaults alongside the runtime. Shows the pool's security defaults together with a hosted UI and SAML federation. Requires its own config because `cognito` is mutually exclusive with the comprehensive config's `discoveryUrl` (see [Inbound Authorization](#inbound-authorization)).

[sample-config-cognito.yaml](sample_configs/sample-config-cognito.yaml)

```yaml
# Contents available via above link
--8<-- "target/docs/packages/apps/ai/bedrock-agentcore-runtime-app/sample_configs/sample-config-cognito.yaml"
```

#### MDAA-Managed Cognito with Hosted UI Variant

Adds the Cognito hosted UI to the MDAA-managed pool, enabling the authorization code grant for callers that sign a user in through a browser front end. Choose this variant when a web front end logs the user in, rather than the caller invoking `InitiateAuth` directly. Shows a hosted UI on its own, with no federation — the plain browser-sign-in case.

[sample-config-cognito-hosted-ui.yaml](sample_configs/sample-config-cognito-hosted-ui.yaml)

```yaml
# Contents available via above link
--8<-- "target/docs/packages/apps/ai/bedrock-agentcore-runtime-app/sample_configs/sample-config-cognito-hosted-ui.yaml"
```

#### MDAA-Managed Cognito with OIDC Federation Variant

Federates the MDAA-managed pool to an enterprise OIDC identity provider, enabling it on the app client alongside Cognito-native sign-in. Choose this variant when users authenticate through a corporate IdP that speaks OIDC. Requires its own config because `cognito.federation` accepts at most one of `saml` or `oidc`, so this branch cannot coexist with the SAML example.

> **Supply `oidc.clientSecret` as a Secrets Manager dynamic reference, not plaintext.** Cognito requires the secret's value when the identity provider is registered, so whatever you put in config is what CloudFormation receives — a literal string is rendered in cleartext into the template's `ProviderDetails` and is then readable by anyone with `cloudformation:GetTemplate` on the stack. Reference the secret instead, and CloudFormation resolves it at deploy time while the template stores only the pointer:
>
> ```yaml
> clientSecret: '{{resolve:secretsmanager:arn:aws:secretsmanager:us-east-1:111122223333:secret:my-oidc-secret:SecretString:clientSecret}}'
> ```
>
> Write the ARN out in full: MDAA's `{{region}}` and `{{account}}` placeholders are not substituted inside a `{{resolve:...}}` reference, because the nested braces defeat the substitution.
>
> The same applies to `saml` federation only if your IdP requires a secret; SAML metadata URLs are not sensitive.

[sample-config-cognito-oidc.yaml](sample_configs/sample-config-cognito-oidc.yaml)

```yaml
# Contents available via above link
--8<-- "target/docs/packages/apps/ai/bedrock-agentcore-runtime-app/sample_configs/sample-config-cognito-oidc.yaml"
```

#### Automatic Containment Variant

Starts `contain` when the execution role is denied a call to a listed service, with two of two approvers required and the alarms topic notified of each match. Choose this variant when the runtime should contain itself without a detection team wiring a trigger. Requires its own config because `autoContain` needs containment enabled, which the comprehensive config turns off alongside its `roleArn`. See [Automatic Containment](#automatic-containment).

[sample-config-auto-contain.yaml](sample_configs/sample-config-auto-contain.yaml)

```yaml
# Contents available via above link
--8<-- "target/docs/packages/apps/ai/bedrock-agentcore-runtime-app/sample_configs/sample-config-auto-contain.yaml"
```

#### Automatic Containment Signals-Only Variant

Starts `contain` only when GuardDuty reports a Medium or higher finding about the execution role, or when a DNS Firewall or Network Firewall alarm forwarded from a central networking account enters ALARM, with one approver required and the alarms topic notified of each match. Choose this variant to contain on GuardDuty findings and alarms without the denied-calls rule and its CloudTrail-trail prerequisite. Requires its own config because `deniedCalls: false` cannot be combined with the `eventSources` the other variant sets. See [Automatic Containment](#automatic-containment).

[sample-config-auto-contain-signals-only.yaml](sample_configs/sample-config-auto-contain-signals-only.yaml)

```yaml
# Contents available via above link
--8<-- "target/docs/packages/apps/ai/bedrock-agentcore-runtime-app/sample_configs/sample-config-auto-contain-signals-only.yaml"
```

### CloudWatch Alarms

Add an optional `alarms` block to create CloudWatch alarms on the AgentCore service operational metrics (CloudWatch namespace `AWS/Bedrock-AgentCore`) and notify an SNS topic on breach. The presence of the `alarms` block enables alarms — there is no separate `enabled` flag, and omitting the block deploys no alarms. The comprehensive config above includes a populated `alarms` block.

Two alarms are supported, each opt-in via its threshold:

- **Error rate** (`errorRateThreshold`) — a metric-math alarm on `SystemErrors + UserErrors` as a percentage of `Invocations` over the evaluation period. Useful for detecting error spikes and bursts of failed (e.g. auth-denied) invocations.
- **Throttle count** (`throttleCountThreshold`) — an alarm on the sum of the `Throttles` metric, indicating quota exhaustion or abuse.

At least one threshold must be set. Provide a notification target via exactly one of:

- `notificationTopicArn` — an existing SNS topic ARN, or
- `createNotificationTopic: true` — have MDAA create a CMK-encrypted SNS topic (reusing the runtime's log-group KMS key) and export its ARN to SSM.

#### Subscribing to the notification topic

Creating a topic is not the same as being notified by it. **A topic with no subscribers accepts every alarm notification and discards it.** This same topic is also the sole delivery path for the [EventBridge rules](#eventbridge-alerting), so an unsubscribed topic silences both features.

Set `notificationEmails` to subscribe one or more addresses. Each recipient receives an SNS confirmation request and must confirm before delivery begins:

```yaml
alarms:
  throttleCountThreshold: 100
  createNotificationTopic: true
  notificationEmails:
    - 'agentcore-ops@example.com'
    - 'oncall@example.com'
```

Two guardrails:

- If `createNotificationTopic: true` and no `notificationEmails` are supplied, MDAA emits a **synth-time warning** — the topic will receive notifications that go nowhere. It is a warning rather than an error because subscriptions can legitimately be managed out-of-band (a chatbot integration, or an existing distribution list attached outside MDAA) using the topic ARN exported to SSM.
- `notificationEmails` combined with `notificationTopicArn` **fails at synth**. MDAA does not modify a topic it did not create, and the deploying role would not hold `sns:Subscribe` on an externally-owned one. Subscribe on the existing topic directly, or switch to `createNotificationTopic: true`.

Alarms are scoped to the deployed runtime automatically, using the **full dimension set the AgentCore service publishes** — `Resource` (the runtime ARN), `Operation` (`InvokeAgentRuntime`), and `Name` (`<runtime-name>::<qualifier>`). All three are required: CloudWatch matches dimensions _exactly_ rather than as a subset, so an alarm naming only some of them receives zero datapoints and stays in `OK`. There is normally no reason to set `dimensions` yourself — doing so replaces the whole derived set.

Note that because the `Name` dimension embeds the endpoint qualifier, the service emits a **separate metric stream per endpoint**. The alarms observe the endpoint this module creates (or `DEFAULT` when no `runtimeEndpoint` is configured); invocations through a different endpoint are not counted. CloudWatch's `SEARCH()` would span all qualifiers but is not supported on alarms.

`metricNamespace`, `periodSeconds`, `evaluationPeriods`, and `datapointsToAlarm` are also overridable. `periodSeconds` must be 1, 5, 10, 30, or a multiple of 60.

On low-traffic runtimes the default of a single 5-minute evaluation period makes the error-rate alarm noisy: one error out of one invocation is a 100% error rate. Pair `evaluationPeriods` with `datapointsToAlarm` to require several breaching periods, as the comprehensive config does.

Both alarms use `treatMissingData: notBreaching`, so an idle runtime that emits no datapoints reports `OK` rather than `INSUFFICIENT_DATA`. Note the consequence: a runtime serving zero invocations is indistinguishable from a healthy idle one.

```yaml
alarms:
  # Alarm when the error rate exceeds 10% of invocations over the period
  errorRateThreshold: 10
  # Alarm when the throttle count exceeds 100 over the period
  throttleCountThreshold: 100
  # Create a CMK-encrypted SNS topic for notifications (mutually exclusive
  # with notificationTopicArn)
  createNotificationTopic: true
  # Require 2 of 3 breaching 5-minute periods before paging
  evaluationPeriods: 3
  datapointsToAlarm: 2
```

To notify an existing SNS topic instead of creating one, use the `notificationTopicArn` path shown in the [Existing Notification Topic Variant](#existing-notification-topic-variant) below.

#### Existing Notification Topic Variant

Notifies an existing SNS topic via `alarms.notificationTopicArn` instead of creating one. Choose this variant when you already manage a central notification or incident topic and want the runtime's alarms to publish to it. This has its own sample because `notificationTopicArn` and `createNotificationTopic` (used in the comprehensive config) are mutually exclusive.

Note that MDAA cannot inspect or modify a topic it does not own, so it emits a synth-time warning: ensure the topic is CMK-encrypted, allows `cloudwatch.amazonaws.com` to `sns:Publish` and to use its key, and has at least one subscriber. EventBridge rules (`eventBridgeAlerts`, `containment.autoContain`) publish through their own delivery roles, so the topic policy needs no `events.amazonaws.com` grant; a CMK's key policy must let those roles use the key.

[sample-config-alarms-existing-topic.yaml](sample_configs/sample-config-alarms-existing-topic.yaml)

```yaml
# Contents available via above link
--8<-- "target/docs/packages/apps/ai/bedrock-agentcore-runtime-app/sample_configs/sample-config-alarms-existing-topic.yaml"
```

### EventBridge Alerting

Where alarms detect _statistical_ conditions (a rate or a count over a period), EventBridge rules detect _individual_ events as they happen. Add an optional `eventBridgeAlerts` block to create rules matching this runtime's AgentCore CloudTrail events. As with `alarms`, the presence of the block enables it — there is no separate `enabled` flag. The comprehensive config above includes a populated block.

**`eventBridgeAlerts` requires an `alarms` block** that either creates a notification topic (`createNotificationTopic: true`) or references one (`notificationTopicArn`). That topic is the default target for every rule; configuring `eventBridgeAlerts` without one fails at synth rather than deploying rules that notify nothing.

**Prerequisite: a CloudTrail trail** in the account/region logging the AgentCore events you want to match. CloudTrail delivers API-call events to the default event bus, which is what these rules match. Management events (the lifecycle APIs such as `UpdateAgentRuntime`) are logged by default on any trail; **data events (invocation) are off by default** and must be enabled explicitly. A rule whose events are not covered by a trail will never match.

Deploy the trail with the [audit-trail](../../governance/audit-trail-app/README.md) module. The two rules have different requirements: `config-change` matches management events, so any trail satisfies it, while `auth-failure` matches an invocation **data** event and needs a `dataEventSelectors` entry for `AWS::BedrockAgentCore::Runtime`. See [Enabling EventBridge alerting on AgentCore invocations](../../governance/audit-trail-app/README.md#enabling-eventbridge-alerting-on-agentcore-invocations) for a worked trail config, and [Data Event Selectors](../../governance/audit-trail-app/README.md#data-event-selectors) for the property reference, cost scoping, and the EventBridge delivery lag. For enabling data events on a trail MDAA does not own, see [AgentCore Security Prerequisites](https://github.com/aws-samples/sample-config-modern-data-architecture-accelerator/blob/main/agentic_app/security-best-practices/YOUR-RESPONSIBILITIES.md#3-cloudtrail-data-events).

**Keep `includeManagementEvents: true` on that trail.** Advanced event selectors replace a trail's default selectors, so a trail carrying only data selectors logs no control plane events at all — which silences `config-change` while leaving it deployed and apparently healthy.

Rules are a **keyed map**. Each key becomes part of the rule's resource name, so keep keys stable across deployments. Each rule matches on `errorCodes`, `eventNames`, or both:

- `errorCodes` — CloudTrail `errorCode` values (e.g. `AccessDenied`), for detecting repeated auth failures.

  > **These are CloudTrail `errorCode` values, not SDK exception names — and for authorization failures the two differ.** An IAM denial is returned to the caller as `AccessDeniedException`, but CloudTrail records it as plain **`AccessDenied`**. **Do not configure `AccessDeniedException`** — a rule using it will never match. The exception name is not fictional; agent code catches exactly that string on [workload access token](#workload-access-tokens) expiry. It is simply not what lands in a CloudTrail record.
  >
  > Service-specific API errors _do_ keep the suffix (`ResourceNotFoundException`, `ValidationException`), so the distinction is between IAM's normalized denial and a service's own error — not a per-error quirk. Confirm the exact value in a real record before adding a code:
  >
  > ```bash
  > aws cloudtrail lookup-events \
  >   --lookup-attributes AttributeKey=EventSource,AttributeValue=bedrock-agentcore.amazonaws.com \
  >   --query 'Events[].CloudTrailEvent' --output text | python3 -c "
  > import json,sys
  > for line in sys.stdin: print(json.loads(line).get('errorCode','(none)'))"
  > ```
  >
  > Note `InvokeAgentRuntime` is a CloudTrail **data** event, so it never appears in `lookup-events` — read those records from the trail's S3 bucket instead.

- `eventNames` — AgentCore API names (e.g. `UpdateAgentRuntime`, `DeleteAgentRuntime`), for detecting configuration changes made outside IaC.

At least one of the two is required. Note that setting **both ANDs them**: the rule then matches only calls to one of those APIs that failed with one of those error codes.

Configuration supplies only those two fields. MDAA owns the rest of the event pattern — the `source`, the `detail-type` (`AWS API Call via CloudTrail`), the `eventSource`, and the scoping to this runtime. A raw `pattern` passthrough is deliberately **not** exposed, since a pattern that matches nothing still deploys successfully and gives no indication that it is inert.

Two details of the generated pattern are worth knowing, because they explain how the rules find your runtime:

- **Rules are scoped by every identity form CloudTrail records** — `requestParameters.agentRuntimeId`, `requestParameters.agentRuntimeArn`, and `resources[].ARN` — combined with `$or`. All three are needed because the field carrying the runtime's identity differs per API: `InvokeAgentRuntime` events carry a **null** `requestParameters` and identify the runtime _only_ in the `resources` array, while the lifecycle APIs use `requestParameters`. An EventBridge pattern naming a field the event lacks does not match.
- **The AgentCore CloudTrail source is matched, with a forward-compatible fallback.** AgentCore is served by two endpoints (control plane and data plane), but CloudTrail records both under the single `eventSource` `bedrock-agentcore.amazonaws.com`. The `bedrock-agentcore-control` variant is also listed in case the service later splits them; since an EventBridge list is an OR, a value that never appears cannot narrow matching.

Notification is **EventBridge → SNS**, with an input transformer rendering a readable message (principal, error code, source IP, event name). No Lambda is created for notification — SNS already delivers to email, Slack, or PagerDuty via subscription.

`targetLambdaArn` optionally attaches a **customer-supplied** remediation function as an additional target, for site-specific actions MDAA does not create. To contain the agent itself, start the module's [`contain` runbook](#containment-runbooks) instead; these rules match caller activity, so see [Automatic Containment](#automatic-containment) and [Example EventBridge trigger](#example-eventbridge-trigger) for rules keyed to the execution role. The rule grants EventBridge `lambda:InvokeFunction` on a same-account function; a cross-account function must grant that permission on its own side.

Each rule publishes through its own delivery role, which EventBridge can assume only for that rule and whose identity policy grants `sns:Publish` on the topic, so an existing topic referenced by ARN needs no `events.amazonaws.com` grant in its topic policy. Do not add one: it would let every rule in the account publish. If the existing topic is CMK-encrypted, MDAA cannot change its key policy and emits a synth-time warning: the key policy must let the rules' delivery roles use the key, or the rules will match but deliver nothing.

```yaml
eventBridgeAlerts:
  rules:
    auth-failure:
      description: 'Denied AgentCore invocations'
      # 'AccessDenied' — the value CloudTrail records for an IAM denial.
      # NOT 'AccessDeniedException', which CloudTrail never emits for authorization.
      errorCodes: ['AccessDenied']
      # Notifies the alarms topic above by default
    config-change:
      description: 'Out-of-band runtime configuration change'
      eventNames: ['UpdateAgentRuntime', 'DeleteAgentRuntime']
      # (Optional) Also invoke a customer-supplied remediation function
      targetLambdaArn: 'arn:aws:lambda:us-east-1:123456789012:function:agentcore-remediation'
```

### Observability & Tracing

Traces come from two places that are easy to confuse: **spans are emitted by your container** and **routed by this module**. The module cannot emit them on your behalf, and the container cannot choose where they land.

#### Container prerequisites — required, and silent when missing

Emitting spans at all requires two things inside your image:

```dockerfile
# 1. The ADOT SDK, in pyproject.toml / requirements.txt
#    aws-opentelemetry-distro>=0.18.0
#    boto3

# 2. An entrypoint that runs under opentelemetry-instrument
CMD ["opentelemetry-instrument", "python", "main.py"]
```

> **Without both, the runtime deploys successfully, reports healthy, and emits no traces.** The CloudWatch console cannot distinguish this from an agent receiving no traffic — there is no error, no failed deployment, and no empty-state warning. If you expect traces and see none, check these two things first.
>
> The `>=0.18.0` floor is what makes the span destination below take effect. Earlier versions install and run fine but ignore the setting and deliver to the shared `aws/spans` log group, so spans land outside the protections described here.

#### What this module provides

- **Span destination** — MDAA sets `UNIFIED_TRACES_DESTINATION_ENABLED: 'true'` on every runtime, so spans go to the `spans` log stream of the agent's own log group (`/aws/bedrock-agentcore/runtimes/{agentId}-{qualifier}`) rather than the account-shared `aws/spans` group.

  This matters because a span tree records the agent's decision path — prompts, model inputs and outputs, tool arguments, and tool results — which is the most PII-dense telemetry an agent produces. The per-agent log group already carries this module's always-on CMK encryption, retention policy, and PII masking; `aws/spans` carries **none** of them, and any principal with read access to that one shared group can read span data from every agent in the account.

  MDAA sets this explicitly rather than relying on the service default, which is not stable: per AWS, agents in Regions that support the unified destination default to the agent's log group, while agents created before their Region supported it keep `aws/spans`. Left unset, a deployment's span destination depends on Region and creation date rather than on configuration.

- **Execution-role permission** — the role is granted `logs:PutResourcePolicy`, which AgentCore uses to authorize X-Ray to deliver spans to the log group. It is scoped to **this agent's own log groups** (`/aws/bedrock-agentcore/runtimes/{thisRuntimeName}-*`), not to all runtimes, so one agent's role cannot rewrite another agent's log-group policy. Granted only when the span destination is in use — opt out and the statement is omitted entirely. If you supply your own role via `roleArn`, add this permission yourself — MDAA cannot modify a role it did not create.

- **Transaction Search** — enabled by default via `enableTransactionSearch` (a singleton per account per Region; see [Configuration](#configuration)). Span delivery to the agent's log group requires it.

#### What the service provides — do not override

AgentCore Runtime configures the ADOT SDK's `OTEL_*` variables inside the container. **You do not need to set them, and MDAA deliberately sets none.**

Overriding them replaces a service-maintained configuration with a hand-copied one. `OTEL_SERVICE_NAME` is the sharpest example: per the OpenTelemetry specification it takes precedence over the `service.name` resource attribute the service supplies, so setting it changes the service identity shown in the CloudWatch GenAI Observability console — breaking dashboards, alarms, and saved queries keyed on the previous name.

Recipes that list `OTEL_RESOURCE_ATTRIBUTES`, `OTEL_EXPORTER_OTLP_*`, `AGENT_OBSERVABILITY_ENABLED`, and similar variables are for agents hosted **outside** AgentCore Runtime, which have no service configuring anything for them. They do not apply to this module.

#### Escape hatches

Both are set through `environmentVariables`, where a value you supply always wins over the MDAA default:

```yaml
environmentVariables:
  # Centralize on the shared aws/spans log group instead of this agent's own.
  # Note this forfeits the CMK encryption, retention, and PII masking above.
  UNIFIED_TRACES_DESTINATION_ENABLED: 'false'

  # Unset the service's ADOT defaults entirely, for a third-party observability platform.
  DISABLE_ADOT_OBSERVABILITY: 'true'
```

Changing the destination does not move spans already delivered; only new spans are affected. If you have consumers reading `aws/spans` directly — dashboards, SIEM ingestion, saved Logs Insights queries — repoint them at the per-agent log group. Note also that spans and application logs then share one log group, so that group's retention policy governs both signals and its ingestion volume rises.

#### Trace context propagation

Pass these headers when invoking the runtime to correlate traces across services:

| Header                                        | Purpose                                                                            |
| --------------------------------------------- | ---------------------------------------------------------------------------------- |
| `traceparent`                                 | W3C standard trace context — cross-service correlation with modern tracing systems |
| `X-Amzn-Trace-Id`                             | X-Ray format equivalent (`Root=…;Parent=…;Sampled=1`)                              |
| `X-Amzn-Bedrock-AgentCore-Runtime-Session-Id` | Session identifier, for session-based analytics and troubleshooting                |

> **Never put credentials, tokens, or PII in `baggage` values.** The `baggage` header propagates as cleartext HTTP headers across every downstream service and third-party API your agent calls, with no integrity checking and no encryption. Unlike log content, baggage is not covered by the PII masking on the log group — it leaves the boundary entirely. Use it only for non-sensitive routing context.

### Troubleshooting

For common deployment issues and their solutions, see [TROUBLESHOOTING.md](./TROUBLESHOOTING.md).

Common issues:

- [X-Ray Transaction Search Config Already Exists](./TROUBLESHOOTING.md#x-ray-transaction-search-config-already-exists) - `AlreadyExists` error during deployment
- [Cross-Account ECR Access Denied](./TROUBLESHOOTING.md#cross-account-ecr-access-denied) - `Failed to pull image` error in cloudwatch logs

---

[Config Schema Docs](SCHEMA.md)

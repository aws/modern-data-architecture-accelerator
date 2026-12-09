# Change Log

## [NEXT_RELEASE_VERSION] - NEXT_RELEASE_DATE

### New Features

#### Bedrock AgentCore Policy Module

- Added the `@aws-mdaa/bedrock-agentcore-policy` module, deploying an `AWS::BedrockAgentCore::PolicyEngine` and its Cedar `AWS::BedrockAgentCore::Policy` resources — a deterministic, out-of-band authorization layer for Gateway-fronted agent tool calls. The engine is always encrypted with a customer-managed KMS key; `enforcementMode` is required on every policy with no default (AWS defaults to `ACTIVE`), and `enforcementMode: ACTIVE` additionally requires `validationMode: FAIL_ON_ANY_FINDINGS` explicitly. See [Deployed Resources](packages/apps/ai/bedrock-agentcore-policy-app/README.md#deployed-resources).
- Added optional `gatewayReference` to substitute `{{gateway_arn}}` and `{{target:<key>}}` tokens in every policy's `cedarFile`, so the same Cedar file works across environments without hardcoding a deploy-time gateway ARN or a target's MDAA-sanitized tool-name prefix. See [Cedar Token Substitution](packages/apps/ai/bedrock-agentcore-policy-app/README.md#cedar-token-substitution).

#### Bedrock Builder Module

- Added `policyEngine.policies` on a gateway: the engine, the gateway attached to it, its targets and every Cedar policy are created in the gateway's own stack in one deploy, with `{{gateway_arn}}` and `{{target:<key>}}` resolved from that stack and no `gatewayReference`. `policyEngineArn` and `policies` are mutually exclusive; `policyEngineArn` attachments are unchanged. See [Inline Policy Engine and Policies](packages/constructs/L3/ai/bedrock-agentcore-gateway-l3-construct/README.md#inline-policy-engine-and-policies). Changing the module KMS key of a deployed gateway with inline policies fails at deploy; see [Changing the module KMS key](packages/apps/ai/bedrock-builder-app/README.md#cedar-policies-in-the-gateways-stack).
- Each Aurora PgVector vector store now publishes `cluster/<store>/reader-endpoint` and `cluster/<store>/resource-id` to SSM, with outputs and exports. `Upgrade impact:` adds two parameters and two outputs per store in place, counting toward the 200-output stack quota; a deploy fails if a parameter already exists at a new path. See [Deployed Resources](packages/apps/ai/bedrock-builder-app/README.md#deployed-resources).
- Added optional `gateways.<name>.policyEngine` to attach an AgentCore Policy Engine to a gateway, including the required `kmsKeyArn` and a `kms:Decrypt` grant on it for the gateway's execution role. A gateway with `policyEngine` cannot also set `role`: the grants go on a dedicated MDAA-created role. Existing gateways without `policyEngine` are unchanged. See [Deployed Resources](packages/apps/ai/bedrock-builder-app/README.md#deployed-resources).
- Every gateway's vended audit log group now always masks PII with a CloudWatch data protection policy, extendable via `logDelivery.dataProtection.additionalIdentifiers`. `Upgrade impact:` the policy is added in place on the existing log group, no resource is replaced; readers see masked values unless they hold `logs:Unmask`, and events logged before the deploy stay unmasked. See [Deployed Resources](packages/apps/ai/bedrock-builder-app/README.md#deployed-resources).

#### DataOps Project and SageMaker Project Modules

- Added optional `connections` to link a SageMaker Unified Studio project to an existing Redshift workgroup or cluster (secret, username/password, IAM or IAM Identity Center authentication), `dataSources.<key>.redshift` to publish its tables, and `subscriptionTargets` to subscribe into its schemas. Existing configs are unchanged. See [Redshift Connections, Data Sources and Subscription Targets](packages/apps/governance/sagemaker-project-app/README.md#redshift-connections-data-sources-and-subscription-targets).

- Added optional `nameOverride` on connections, data sources and subscription targets, and `databases.<db>.datasourceNameOverride` in the DataOps Project module, to set their SageMaker Unified Studio names verbatim. Setting or changing `nameOverride` on a connection or an `s3` data source replaces that connection, which gets a new ID. See [Custom Names](packages/apps/governance/sagemaker-project-app/README.md#custom-names).

- Each project's user role is now published to SSM, so other modules can reference it with `arn: ssm:...` and keep the same config when the project is recreated. This includes the DataOps Project module's `sagemaker` path. `Upgrade impact:` delete any parameter already at the new paths before upgrading. See [Deployed Resources](packages/apps/governance/sagemaker-project-app/README.md#deployed-resources).

#### Bedrock Builder Module

- Added `memories` for AgentCore Memory, with semantic, summary, user preference and episodic strategies, explicit event and record expiry, and access and erasure roles. See [AgentCore memories](packages/apps/ai/bedrock-builder-app/README.md#agentcore-memories).
- Added optional `tier` (`CLASSIC` or `STANDARD`) and `crossRegionProfileId` to guardrails, to opt in to the Standard safeguard tier, which adds language support and prompt leakage detection through a cross-Region guardrail profile. A Standard-tier guardrail publishes its profile ID to SSM as `guardrail/<name>/profile-id`. See [Guardrail safeguard tier](packages/apps/ai/bedrock-builder-app/README.md#guardrail-safeguard-tier).
- Added `evaluators`, `onlineEvaluations` and `evaluationAlarms` for AgentCore Evaluations: custom evaluators, continuous evaluation of an agent's sampled traffic with a role scoped to its log group, score alarms, and a no-scores alarm that is on by default. Editing a custom evaluator replaces it. See [AgentCore evaluations](packages/apps/ai/bedrock-builder-app/README.md#agentcore-evaluations).
- Added `enforce` to a harness `guardrail`, refusing the harness's model calls that do not name the guardrail. On by default; `enforce: false` leaves the guardrail advisory. `Upgrade impact:` a harness with a guardrail starts refusing model calls that do not name it, and one with a referenced `role` fails synth until it sets `enforce`. See [Mandatory harness guardrail](packages/apps/ai/bedrock-builder-app/README.md#mandatory-harness-guardrail).

#### DataOps Aurora Module

- Each cluster now publishes `cluster/<cluster>/reader-endpoint` and `cluster/<cluster>/resource-id` to SSM with outputs and exports; with `projectName`, also SSM-only `aurora/reader-endpoint/<cluster>` and `aurora/resource-id/<cluster>`. `Upgrade impact:` additive; a deploy fails if a parameter already exists at a new path. See [Published SSM Parameters](packages/apps/dataops/dataops-aurora-app/README.md#published-ssm-parameters).

#### Bedrock Settings Module

- Added optional `enforcedGuardrail` to apply a numbered guardrail version to every Bedrock model invocation in the account and Region, including calls that name no guardrail, evaluating all of each request by default. See [Enforced guardrail](packages/apps/ai/bedrock-settings-app/README.md#enforced-guardrail).

#### Bedrock AgentCore Runtime Module

- Added optional `guardrail` to put the agent's model calls behind a Bedrock Guardrail, refusing calls that do not name it unless `enforce` is false. See [Bedrock Guardrail](packages/apps/ai/bedrock-agentcore-runtime-app/README.md#bedrock-guardrail).
- Added opt-in `containment.autoContain`, which starts the `contain` runbook, after approval if configured, when a runtime's execution role is denied a call to a listed service (by default EC2, CloudTrail or GuardDuty; `deniedCalls: false` turns this off), on GuardDuty findings about the role (`guardDuty`), or on named CloudWatch alarms, including forwarded ones (`alarms`). Existing configs are unchanged; see [Automatic Containment](packages/apps/ai/bedrock-agentcore-runtime-app/README.md#automatic-containment) for each signal's prerequisites and the outage a match causes.
- The `contain` and `release` runbooks take optional `Approvers` and `MinRequiredApprovals` inputs, so release can require one or more approvers, and `contain` takes `SkipIfContained`. `Upgrade impact:` every runtime stack with containment enabled updates both runbooks and grants the contain automation role new read-only permissions, which a permissions boundary or SCP must allow. See [Containment Runbooks](packages/apps/ai/bedrock-agentcore-runtime-app/README.md#containment-runbooks) and, for the actions to allow, [Permissions boundaries, SCPs and opting out](packages/apps/ai/bedrock-agentcore-runtime-app/README.md#permissions-boundaries-scps-and-opting-out).
- `eventBridgeAlerts` rules now publish to the alarms topic through a delivery role that EventBridge can assume only for that rule in this account. `Upgrade impact:` in stacks with `eventBridgeAlerts`, the next deploy replaces each rule's SNS delivery role; notifications continue. See [EventBridge Alerting](packages/apps/ai/bedrock-agentcore-runtime-app/README.md#eventbridge-alerting).
- Added optional `resourcePolicy.allowPrincipals` to restrict which IAM roles can invoke a SigV4 runtime, wherever its VPC endpoint comes from; a SigV4 runtime with no principal restriction now gets a synth warning. See [Restricting SigV4 callers](packages/apps/ai/bedrock-agentcore-runtime-app/README.md#restricting-sigv4-callers-resourcepolicy).

#### DataOps Project Module

- A role in another account referenced by a literal `arn:` in `projectExecutionRoles`, `dataEngineerRoles` or `dataAdminRoles` now deploys and is granted by ARN, including `DATA_LOCATION_ACCESS` for execution roles. `Upgrade impact:` a same-named local role previously granted in its place loses those grants. See [Cross-Account Role References](CONFIGURATION.md#cross-account-role-references).

#### SageMaker Project Module

- Added support for an on-demand DataLake environment: `deploymentMode` on a project profile's `DataLake` environment, previously ignored, now applies, and still defaults to `ON_CREATE`. `Tooling` stays `ON_CREATE` and the reserved deployment orders stay fixed, now with a synth warning when a config sets them otherwise. `Upgrade impact:` a profile that already sets `DataLake.deploymentMode: ON_DEMAND` changes on redeploy, and new projects on it no longer get the DataLake environment automatically. See [Project Profiles](packages/apps/governance/sagemaker-project-app/README.md#project-profiles).

#### Neptune Module

- New `@aws-mdaa/neptune` module and `basic_neptune` starter kit: VPC-bound Amazon Neptune graph clusters with IAM database authentication, CMK encryption, CMK-encrypted audit logging, deletion protection enabled and egress denied by default, plus optional Serverless scaling, bulk-loader/export role association, CloudWatch alarms, and connection details published to SSM. See the [module README](packages/apps/analytics/neptune-app/README.md).

#### Lake Formation Settings Module

- Added optional `enableRedshiftManageAccess` to grant the DataZone manage-access role the permissions it needs to fulfill subscriptions to Redshift tables, replacing manual or post-deploy policy attachment. See [Deployed Resources](packages/apps/governance/lakeformation-settings-app/README.md#deployed-resources).

#### DataOps Aurora Module

- Added Aurora Serverless v2 auto-pause for dev/test clusters: `minCapacity` now accepts 0, and the new `autoPauseSeconds` (default 300) sets how long the cluster stays idle before pausing. See [Capacity and Readers](packages/apps/dataops/dataops-aurora-app/README.md#capacity-and-readers).
- `numberOfReaders` now accepts 0 for a writer-only cluster; it was rejected at synth before. Existing configs without `numberOfReaders` keep their single reader. `Upgrade impact:` lowering `numberOfReaders` on a deployed cluster leaves the removed reader running and billed, because instances are retained; delete it manually. See [Capacity and Readers](packages/apps/dataops/dataops-aurora-app/README.md#capacity-and-readers).

#### RDS Constructs

- `MdaaRdsServerlessCluster` and `MdaaAuroraPgVector` now create a writer-only cluster for `numberOfReaderInstances: 0` instead of one reader, and negative or fractional values fail at synth. `Upgrade impact:` code that passed 0 loses its reader from the stack on redeploy; the instance is retained, so delete it manually.

### Bug Fixes

- Fixed the SageMaker module's Tooling key blocking SageMaker Unified Studio serverless workflows (`Access denied to logGroup or KmsKey`), and log groups failing to use the Tooling key of an associated account in another Region. `Upgrade impact:` the Tooling key policy is updated on the next deploy; a manually added `/aws/mwaa-serverless/*` statement is replaced and no longer needed. See [Security/Compliance Details](packages/apps/governance/sagemaker-app/README.md#securitycompliance-details).
- Fixed the Bedrock AgentCore Runtime module's `enforceVpcOnly` resource policy letting any caller inside the VPC run commands, open an interactive shell, or delegate a user ID in the runtime's sessions; it now grants invocation only. `Upgrade impact:` a caller that used those through the VPC without its own identity-policy grant is denied after redeploy; grant the actions to that role directly. See [VPC-Only Enforcement Variant](packages/apps/ai/bedrock-agentcore-runtime-app/README.md#vpc-only-enforcement-variant).
- Fixed the Bedrock Builder module publishing the gateway's ARN as each gateway target's `.../gateway-target/<name>/arn` SSM parameter and output. A target has no ARN of its own, so the value is now published as `.../gateway-target/<name>/gateway-arn`, and `arn` is no longer published. `Upgrade impact:` references to `.../gateway-target/<name>/arn` stop resolving; point them at `.../gateway-target/<name>/gateway-arn` or `.../gateway/<gateway>/arn`. See [Targets](packages/constructs/L3/ai/bedrock-agentcore-gateway-l3-construct/README.md#targets).
- Fixed the DataOps Project module failing to deploy when `projectExecutionRoles` lists an `sso`, `immutable` or other-account role, which no longer gets the `catalog-key-access` policy. `Upgrade impact:` a same-account `immutable: true` execution role loses that policy on redeploy, and a project with no other execution role no longer has the policy, which is deleted.
- The `Failed to resolve role` error now says that a role in another account must be referenced by a literal `arn:`.
- Fixed Lake Formation database grants by name failing to deploy when they give a principal in another account `DROP` or `ALL`, which Lake Formation does not grant across accounts; those are now left out with a CDK warning. Affects the DataOps Project, Lake Formation Access Control and SageMaker Project modules, but not tag-based grants (`tagBasedGrants`).
- Fixed the Roles module's `data-scientist` persona policy granting SageMaker log read access (`logs:Describe*`, `logs:Get*`) only in ca-central-1. It now applies in every region, so roles with `basePersona: data-scientist` can read their SageMaker log groups wherever the module is deployed. `Upgrade impact:` redeploying updates the `data-scientist-base-policy` managed policy in place; no resources are replaced.
- Fixed the Bedrock Builder module accepting a malformed literal harness `guardrail.id`, such as a versioned guardrail ARN, on which every model call of the harness then failed. `Upgrade impact:` such a config now fails at synth.
- Fixed the DataOps DataBrew module rejecting profile job statistic override `parameters` with a config shape error; the parameters now pass through to the job's profile configuration.
- Fixed cross-account SMUS/DataZone projects declaring `metadataForms` failing to deploy with `AccessDeniedException` on `CreateFormType`. `@aws-mdaa/sagemaker-project` now routes form-type creation through a per-account "form-type bridge" role in the domain account when `domainConfigSSMParam` is a cross-account ARN. `@aws-mdaa/sagemaker` creates that bridge role for an associated account only when its new `createFormTypeBridge` property is set. See [Metadata Form Types](packages/apps/governance/sagemaker-project-app/README.md#metadata-form-types). `Upgrade impact:` the domain module, including its associated-account stacks, must be redeployed with `createFormTypeBridge: true` set on the relevant associated account before deploying such a project.
- Fixed `CreateFormType`/`GetFormType`/`CreateGlossary`/`UpdateGlossary` occasionally failing with a transient `AccessDeniedException` immediately after a project-ownership grant was accepted but not yet authoritative in DataZone; these calls now retry with backoff.
- `@aws-mdaa/datazone`/`@aws-mdaa/sagemaker` associated-account RAM share monitoring now waits for both the principal and resource associations (up to 5 minutes), and fails immediately if an association fails.
- Fixed the Bedrock Builder module's `harnesses` sending agent spans to the account-shared `aws/spans` log group. Like the Bedrock AgentCore Runtime module, a harness now sets `UNIFIED_TRACES_DESTINATION_ENABLED: 'true'`, so its spans land in the harness's own CMK-encrypted, PII-masked log group; `'false'` opts out. Both modules now warn at synth on any value other than `'true'`. Spans reach a log group only when X-Ray Transaction Search is on in the account and Region. `Upgrade impact:` spans from a redeployed harness go to the harness log group, so queries on `aws/spans` no longer find them. A harness `endpoint` pinned with `targetVersion` runs that version's configuration, so it keeps sending spans to `aws/spans` until `targetVersion` points at a version created after the upgrade. See [Security/Compliance Details](packages/apps/ai/bedrock-builder-app/README.md#securitycompliance-details).
- Fixed the Bedrock Builder module's `harnesses` and the Bedrock AgentCore Runtime module leaving a named endpoint's log group without the CMK, retention and PII masking, because the service creates that group only on the endpoint's first invocation. The log-protection custom resource now creates it at deploy time with all three, and re-runs when the endpoint changes. Like the service-created groups, it is kept when the stack is deleted. `Upgrade impact:` redeploying re-runs log protection for every runtime and harness. See [Deployed Resources](packages/apps/ai/bedrock-agentcore-runtime-app/README.md#deployed-resources).
- The Bedrock Builder module's data-source sync Lambda created by `enableSync` now runs with its own role, which can only start ingestion jobs on its knowledge base, use the module KMS key and write its own logs, instead of the knowledge base execution role. `syncLambdaRoleArn` is still ignored with `enableSync`, now with a synth warning. `Upgrade impact:` redeploying creates the role and moves the sync Lambda to it in place; the knowledge base role is unchanged. See [Security/Compliance Details](packages/apps/ai/bedrock-builder-app/README.md#securitycompliance-details).
- Hardened the Bedrock Builder module's gateway audit-log delivery grant on the module KMS key: its `kms:EncryptionContext:SourceArn` condition now uses `ArnLike` instead of `StringEquals`, so it also matches concrete log ARNs in the same account and Region. `Upgrade impact:` redeploying updates the key policy in place; no action is needed.

- Fixed `AlreadyExists` failure when re-associating an AWS account to a SMUS/DataZone domain (`@aws-mdaa/datazone`, `@aws-mdaa/sagemaker`). DataZone has no DeleteUserProfile API, so a disassociated account's `AWS::DataZone::UserProfile` outlives the stack and is left in a status family (`NOT_ASSIGNED`/`DEACTIVATED`) the native resource's always-`ACTIVATED` request cannot adopt. A new `Custom::UserProfileAdoption` resource now runs before each associated-account CDK user and custom-resource role `AWS::DataZone::UserProfile`, resolving the existing profile's status family and overriding the native resource's requested status accordingly. Existing `AWS::DataZone::UserProfile` resources and logical ids are unchanged, so upgrading existing stacks does not replace or deactivate profiles.
- Fixed custom resource and handler Lambdas that could not write CloudWatch Logs in the QuickSight Account, QuickSight Project, QuickSight Namespace, M2M API, Glue Catalog Settings, Data Lake, Data Science Team and GAIA v2 modules, and, with a custom naming module, in other modules that use MDAA custom resources. `Upgrade impact:` redeploying updates the affected IAM policies in place; no resources are replaced.

- Fixed SMUS/DataZone domain deployments (`@aws-mdaa/datazone`, `@aws-mdaa/sagemaker`) failing on a fresh domain with "Principal provided is not valid" when a domain or domain unit `authorizationPolicies` or `authorizations` principal (including the deprecated `allowedUsers`/`allowedGroups`) refers to a user, group or associated account by name or by a literal identifier managed in the same domain; the policy grant is now created after the matching user or group profile. Existing stacks only gain dependency ordering; no resources are replaced.
- Fixed the S3 Tables module README and the CLI README using `npx mdaa`, which only resolves inside a project that has `@aws-mdaa/cli` installed. They now use `npx @aws-mdaa/cli`.

### Deprecations

- **RDS Constructs `scaling` prop, removal target v1.12.0**: the `scaling` prop of `MdaaRdsServerlessCluster` (CDK's Serverless v1 `ServerlessScalingOptions`) is deprecated in favor of the new `minCapacity`, `maxCapacity` and `autoPauseDuration` props. Using it emits a synth warning, and combining it with the new props fails at synth. MDAA modules already use the new props, so module configs need no change; only code that builds `MdaaRdsServerlessCluster` directly has to migrate.

### Removed

- **MDAA Installer removed**: the installer (`installer/`), published as the `MdaaInstallerStack.template` CloudFormation template, has been deleted, and MDAA no longer publishes a CloudFormation template. Deploy with the `mdaa` CLI instead: scaffold a config with `npx @aws-mdaa/cli init <directory>` (see the [CLI README](packages/cli/README.md)) and deploy it as described in [DEPLOYMENT.md](DEPLOYMENT.md). `Upgrade impact:` existing installer stacks are left as they are and get no further updates. To keep managing the module stacks an installer deployed, use its `OrgName` and starter kit in your CLI config; otherwise `mdaa deploy` creates a second set of stacks. Then delete the installer stack, whose CodeBuild role has `AdministratorAccess`: this removes only its build resources, not the module stacks, and leaves its KMS key to be scheduled for deletion by hand. **Breaking change** for anyone deploying from the installer template.

### General Changes

- Updated `@aws-cdk/aws-redshift-alpha` to 2.274.0-alpha.0 to address CVE-2026-115418, along with `aws-cdk-lib` 2.274.0 and the `aws-cdk` CLI 2.1145.0; a globally installed `aws-cdk` CLI must be 2.1145.0 or later. `Upgrade impact:` redeploying updates Data Warehouse audit logging and the default Step Functions roles of the SageMaker Ground Truth and SageMaker Model Monitoring modules in place; no resources are replaced.

## [1.10.1] - 2026-11-19

### New Features

#### Bedrock Builder Module

- Added optional `deniedTopics` and `wordFilters` (custom words plus the AWS-managed profanity list) to guardrails. Content filters, denied topics and word filters accept per-direction `inputAction`/`outputAction`/`inputEnabled`/`outputEnabled`, including a detect-only `NONE` action. Existing guardrails are unchanged. See the [guardrail construct README](packages/constructs/L3/ai/bedrock-guardrail-l3-construct/README.md).

- Added opt-in `versionPublishing` on guardrails to publish an immutable numbered version, republished on each configuration change, with its number and versioned ARN in SSM as `guardrail/<name>/version` and `guardrail/<name>/version-arn`. Harness `guardrail.id: config:<name>` references then use that version instead of `DRAFT`. Existing configs are unchanged. See [Guardrail versions](packages/apps/ai/bedrock-builder-app/README.md#guardrail-versions).

#### Bedrock Settings Module

- The model invocation log group now always masks PII with a CloudWatch data protection policy, extendable via `logDataProtection.additionalIdentifiers`. `Upgrade impact:` readers of the log group see masked values unless they hold `logs:Unmask`; events logged before the deploy stay unmasked. See [Masking and Retention](packages/apps/ai/bedrock-settings-app/README.md#masking-and-retention).
- Added optional `logRetentionDays` and `s3RetentionDays` for the invocation logs. Logs still never expire by default, so existing configs are unchanged. See [Masking and Retention](packages/apps/ai/bedrock-settings-app/README.md#masking-and-retention).
- Reads of the invocation logs in the module's S3 bucket, including the CloudWatch large-data overflow, are now denied to every principal except the roles listed in the new optional `readRoles`. `Upgrade impact:` principals that read the bucket today lose access until they are listed. See [Who Can Read Invocation Logs in S3](packages/apps/ai/bedrock-settings-app/README.md#who-can-read-invocation-logs-in-s3).

#### Bedrock AgentCore Runtime Module

- Added `contain` and `release` Systems Manager Automation runbooks that deny a runtime's execution role on demand, stopping a compromised agent's AWS calls on both inbound auth paths, including in running sessions. `Upgrade impact:` every runtime stack gains the containment resources, none attached or run; set the new `containment.enabled: false` to opt out. A scoped-down CloudFormation execution role needs SSM document permissions, and an org whose name starts with `aws`, `amazon` or `amzn` fails synth until it opts out. See [Containment Runbooks](packages/apps/ai/bedrock-agentcore-runtime-app/README.md#containment-runbooks) and [Permissions boundaries, SCPs and opting out](packages/apps/ai/bedrock-agentcore-runtime-app/README.md#permissions-boundaries-scps-and-opting-out).
- Synth now fails when a runtime's execution role has no room left for the containment policy. `Upgrade impact:` set the new `@aws-mdaa/managedPoliciesPerRoleQuota` context key if the account's quota was raised. See [Permissions boundaries, SCPs and opting out](packages/apps/ai/bedrock-agentcore-runtime-app/README.md#permissions-boundaries-scps-and-opting-out).

### Bug Fixes

- Fixed AgentCore Runtime and Bedrock Builder (gateway, harness) JWT authorizers passing synth with no `allowedAudience` or `allowedClients`, which AgentCore then rejected at deploy; blank entries are also rejected. `Upgrade impact:` a config with only `discoveryUrl` or with a blank entry now fails at synth. See the [Runtime](packages/apps/ai/bedrock-agentcore-runtime-app/README.md#bring-your-own-idp-discoveryurl) and [Bedrock Builder](packages/apps/ai/bedrock-builder-app/README.md#securitycompliance-details) READMEs.
- Fixed the Bedrock Settings module reporting a deploy with a malformed configuration as successful, leaving invocation logging unconfigured. `Upgrade impact:` a malformed configuration now fails the deploy.
- Fixed the Bedrock Settings module logging a URL that anyone able to read its logs could use to report a false result for its deployment.
- Fixed the Data Lake module granting the LakeFormation role write and delete access to `lakeFormationLocations` entries set to `write: false`; they now get read-only access, as documented. `Upgrade impact:` on redeploy, the LakeFormation role and the principals it vends credentials to lose write and delete access to those locations.
- Fixed the DataZone/SageMaker domain module failing to deploy with `Response object is too long.` once a domain accumulated enough domain units or blueprints. Synth now warns if a single stack's lookups are still likely to exceed the limit.

### General Changes

- The project is now Secure AI Foundations, formerly the Modern Data Architecture Accelerator (MDAA). The rename changes only the README and the documentation site title; the `mdaa` CLI, the `@aws-mdaa` packages, configurations, and deployed resources are unchanged. See [Transition from MDAA](README.md#transition-from-mdaa).
- Updated `aws-cdk-lib` to 2.273.0 to address a CVE in its bundled `brace-expansion`. `Upgrade impact:` redeploying updates some resources in place; none are replaced:
  - The CDK bucket-deployment Lambda now runs on `arm64` with 1024 MB memory by default.
  - Glue connections and SageMaker notebook lifecycle configs now get the `mdaa_*` tags; the deploy role needs `glue:TagResource` and `sagemaker:AddTags`.
  - DataBrew and DMS stacks get extra CloudFormation dependency ordering only.
  - GAIA v2 UIs without a custom domain no longer emit TLS synth warnings (no deployed change); they allow TLSv1, so set `domainName` and `acmCertArn` to enforce TLS 1.2.
  - DataSync task `options` now accepts `objectMetadata` (`PRESERVE` or `NONE`).

## [1.10.0] - 2026-11-06

### Starter Kit Changes

- Rebuilt `genai_foundation` kit on Amazon Bedrock AgentCore, since Bedrock Agents (now Agents Classic) closed to new customers on July 30, 2026. The Bedrock Agent is replaced by an AgentCore Harness that reaches the customer support tools and the knowledge base through an AgentCore Gateway. See the [kit README](starter_kits/genai_foundation/README.md) and [USAGE](starter_kits/genai_foundation/docs/USAGE.md).

### New Features

#### DataOps Project and SageMaker Project Modules

- Added an opt-in `nameOverride` attribute to SMUS / DataZone projects (`projects.<key>` in `@aws-mdaa/sagemaker-project`; `sagemaker.project` / `datazone.project` in `@aws-mdaa/dataops-project`), used verbatim as the project name so the title can be a free-form label like `Customer 360 Analytics`. Optional and additive; other resources keep MDAA naming. Setting it on a deployed project renames it in place. See the [SageMaker Project](packages/apps/governance/sagemaker-project-app/SCHEMA.md#projects_additionalProperties_nameOverride) and [DataOps Project](packages/apps/dataops/dataops-project-app/SCHEMA.md#sagemaker_project_nameOverride) schema docs for accepted values.
- Added an optional `environmentId` to each `environmentConfigs` entry (`projects.<key>.environmentConfigs` in `@aws-mdaa/sagemaker-project`; `sagemaker.project.environmentConfigs` in `@aws-mdaa/dataops-project`), addressing an already-provisioned, `ACTIVE` environment by its live ID instead of by configuration name - required to change anything else about a project (e.g. `nameOverride`) once its environments are `ACTIVE`, per the Bug Fixes entry below. A new `Custom::EnvironmentIdResolver` publishes each configured environment's resolved ID to SSM on every deploy, so you can set `environmentId` to an `ssm:` reference instead of a hardcoded value. See [RENAMING_PROJECTS.md](packages/constructs/L2/datazone-constructs/RENAMING_PROJECTS.md).
- Added the ability to register a raw S3 location as a SageMaker (SMUS) project data source via a new `s3` option on each `dataSources` entry (mutually exclusive with `databaseName`). The project's environment role is granted IAM read access to the registered location by default; optional S3 Access Grants registration (`registerS3AccessGrantLocation`/`s3AccessGrantLocationId`) can be layered on top. See the [SageMaker Project](packages/apps/governance/sagemaker-project-app/SCHEMA.md#projects_additionalProperties_dataSources_additionalProperties_s3) and [DataOps Project](packages/apps/dataops/dataops-project-app/SCHEMA.md#sagemaker_project_dataSources_additionalProperties_s3) schema docs.
- Added opt-in `subscriptionAuthorizedRoleGroups` to `sagemaker` and `datazone` in `@aws-mdaa/dataops-project`, so the listed `projectExecutionRoles`, `dataEngineerRoles`, or `dataAdminRoles` can read the tables the project subscribes to. See [Subscribed Asset Access for Project Roles](packages/apps/dataops/dataops-project-app/README.md#subscribed-asset-access-for-project-roles).
- Added an optional `description` to metadata form fields (`metadataForms` in the SageMaker Project module; `sagemaker.project` in the DataOps Project module), rendered as a Smithy `@documentation` trait. Optional; existing configs are unchanged. See the [SageMaker Project module README](packages/apps/governance/sagemaker-project-app/README.md) for the config surface.
- Added `publishOnImport`, `enableSetting`, `schedule`, `recommendation`, `autoImportDataQualityResult`, and `filterExpressions` to each Glue database (`databaseName`) `dataSources` entry (`dataSources` in the SageMaker Project module; `sagemaker.project.dataSources` in the DataOps Project module), plus a project-level `dataSourceDefaults` inherited by every Glue database data source, including, in the DataOps Project module's SMUS mode, the project's own database-backed data sources (`databases.<db>.createSagemakerDatasource`/`createDatazoneDatasource`). An `s3` data source has no equivalent `AWS::DataZone::Connection` properties, so these defaults are not applied to it, and setting one of these fields directly on an `s3` entry fails synth. A `dataSources` entry can also attach the project's own `metadataForms` via a new `metadataForms` option, pre-populating form field values on every asset the data source imports; the referenced form must be `ENABLED` and its required fields satisfied, validated at synth time. All additive; existing configs that set only `databaseName`/`s3` are unchanged. See the [SageMaker Project](packages/apps/governance/sagemaker-project-app/SCHEMA.md#projects_additionalProperties_dataSourceDefaults) and [DataOps Project](packages/apps/dataops/dataops-project-app/SCHEMA.md#sagemaker_project_dataSourceDefaults) schema docs.

- Added **declarative business glossaries** via a new `glossaries` property on each SageMaker project (`sagemaker.project` in the DataOps Project module), alongside `metadataForms`. Glossaries and their terms are created via the DataZone API, so a `metadataForms` field's `glossaryId` can name a declared glossary (`"<glossaryName>"` or `"<glossaryName>.<termName>"`) instead of a glossary ID created out-of-band; a literal, pre-existing glossary ID string continues to work unchanged. Glossaries/terms are created only when the property is set, but redeploy the DataZone/SageMaker domain module first (see the glossary-creation grant below), or the domain won't yet have granted glossary creation to project owners. A term also has an optional `relatesTo` (other terms it "is a type of") and `readme`. See the [SageMaker Project module README](packages/apps/governance/sagemaker-project-app/README.md#glossaries) for the config surface.

- Every project owner in the domain can now create glossaries and terms, mirroring the existing form-type-creation grant. The existing domain deployments will see an IAM policy and policy-grant diff on the next deploy even when no project sets `glossaries`.

#### Bedrock Builder Module

- Added a `knowledgeBase` gateway target type that exposes a knowledge base to gateway clients, such as harnesses, as a `Retrieve` tool through a generated Lambda connector. Optional `networkConfiguration` runs the connector in your VPC through a `vpcEndpoints` set, which gains a `bedrockAgentRuntime` endpoint. Additive only - existing configs are unchanged. See the [module README](packages/apps/ai/bedrock-builder-app/README.md#knowledge-bases-through-a-gateway).

- Added optional guardrail intervention alarms: set `interventionAlarm` (`countThreshold`, `ratePercentThreshold`) on a guardrail and a module-level `guardrailAlarms` notification target. Each alarm covers every version of the guardrail. Off by default; existing configs are unchanged. See [Guardrail intervention alarms](packages/apps/ai/bedrock-builder-app/README.md#guardrail-intervention-alarms).

#### Bedrock Settings Module

- Added optional `tokenUsageAlarms`, alarming on Bedrock input and output token use per model (across the model and inference-profile IDs listed) and account-wide. Off by default; existing configs are unchanged. See [Token usage alarms](packages/apps/ai/bedrock-settings-app/README.md#token-usage-alarms).

#### M2M API Module

- Added opt-in `allowCallerKeyPath`, letting callers choose an upload's sub-path under `targetPrefix` and its filename through the `sub_path` and `filename` query parameters. Off by default; existing configs are unchanged. See [Caller-Chosen Object Keys](packages/apps/utility/m2m-api-app/README.md#caller-chosen-object-keys).

#### Data Lake Module

- Added per-bucket `transferAcceleration`, enabling S3 Transfer Acceleration so distant clients upload through a CloudFront edge location instead of the bucket's regional endpoint. Optional - omit the property unless a bucket needs it, and existing configs synthesize unchanged. Accelerated transfers are billed per GB, acceleration is only available in some AWS regions, and turning it off requires setting `false` rather than removing the property. See the [module README](packages/apps/datalake/datalake-app/README.md#transfer-acceleration).

### Bug Fixes

- Fixed updates to a deployed SMUS/DataZone project with `environmentConfigs`, such as a `nameOverride` rename, failing once its environments are `ACTIVE` with `environmentConfigurationName without environmentResolvedAccount is not supported. Pass environmentId to update existing environments...`. Adds the optional `environmentId` per entry described above; see [RENAMING_PROJECTS.md](packages/constructs/L2/datazone-constructs/RENAMING_PROJECTS.md). `Upgrade impact:` none for a deployed project with no `environmentConfigs`. One with `environmentConfigs` whose environments are `ACTIVE` needs `environmentId` set before its next update (including a `nameOverride` change) succeeds. Any deployed project with `environmentConfigs` moves to its project profile's latest version (`ProjectProfileVersion: latest`, now required alongside `UserParameters`) on its next deploy, which may pull in environment configurations added to the profile since the project was created.

- Fixed M2M API module uploads failing with `InvalidArgument` when the target bucket is KMS-encrypted, as every MDAA data lake bucket is. The upload Lambda now signs its presigned URLs with SigV4. Existing deployments get an in-place update of the Lambda's code on the next deploy.

- Fixed M2M API module uploads failing for a period after deployment when the target bucket is newly created outside us-east-1. The upload Lambda now presigns its URLs on the bucket's regional endpoint instead of the S3 global endpoint. Existing deployments get an in-place update of the Lambda's code on the next deploy.

- Fixed the Bedrock Builder module being unable to deploy a guardrail with a `promptAttack` content filter. Content filter strengths now accept `NONE`, and a `promptAttack` `outputStrength` other than `NONE` is rejected at synth. See the [module schema](packages/apps/ai/bedrock-builder-app/SCHEMA.md#guardrails_additionalProperties_contentFilters_promptAttack). `Upgrade impact:` none for deployed guardrails, since such a configuration could not deploy; set `outputStrength: NONE` on `promptAttack`.

- Fixed the Bedrock AgentCore Runtime module's named `runtimeEndpoint` staying on the runtime version it was created with, so callers using its qualifier kept invoking the original container image after updates. The endpoint now follows the runtime's current version unless `agentRuntimeVersion` pins it. See the [module schema](packages/apps/ai/bedrock-agentcore-runtime-app/SCHEMA.md#runtimeEndpoint_agentRuntimeVersion). `Upgrade impact:` on the next deploy, an existing named endpoint without `agentRuntimeVersion` moves in place to the runtime's latest version; set `agentRuntimeVersion` to keep it where it is.

### Removed

- **`glossaryCreators` removed** from `authorizations` in `@aws-mdaa/datazone-l3-construct` (DataZone and SageMaker domain modules). DataZone's `CREATE_GLOSSARY` policy never accepts a user/group principal, so this field always failed at deploy; every project owner in the domain can create glossaries unconditionally instead (see above). **Breaking change** for any config setting `authorizations.glossaryCreators`, which must be removed.
- **Bedrock Agent module removed** (deprecated in 1.7.0): the `@aws-mdaa/bedrock-agent-l3-construct` package has been deleted, along with the Bedrock Builder module's `agents` and unused `agentBucketArn` properties, which now fail at synth. Move agents to AgentCore Harnesses (`harnesses`) and AgentCore Gateways: an agent's `foundationModel` becomes the harness `modelId`, `instruction` becomes `systemPrompt`, action groups become Lambda gateway targets (`lambdaArn`), knowledge base associations become `knowledgeBase` gateway targets, and the agent guardrail becomes the harness `guardrail`. The rebuilt [`genai_foundation` kit](starter_kits/genai_foundation/README.md) is a worked example; see also the [module README](packages/apps/ai/bedrock-builder-app/README.md). `Upgrade impact:` removing `agents` from a deployed config deletes those agents on the next deploy, along with their SSM parameters and stack outputs (`agent/<name>/id`, `arn`, `alias-id`); anything that reads them must move to the harness and gateway equivalents. **Breaking change.**

### General Changes

- Updated dependencies to address CVEs (`js-yaml`, `axios`, `smol-toml`, `nx`, `@xmldom/xmldom`, `browserslist`, `baseline-browser-mapping`, `markdown-it`, `linkify-it`, `brace-expansion`, `stream-json`, `@babel/core`)
- Updated `aws-cdk-lib` to 2.263.0. CDK's new built-in CloudFormation template validation is disabled by default in MDAA apps; set `CDK_VALIDATION=true` to enable it.
- Added an `!includeYaml` tag for module config files that parses a referenced YAML file and splices it into the config tree. See [Including Other Files](CONFIGURATION.md#including-other-files).
- Module baseline diff tests (`baselineDiffTestApp` in `@aws-mdaa/testing`) now fail when a sample config's synth produces an error annotation, such as an unsuppressed CDK Nag finding, and no longer write or update a baseline for it. See [Diff Baseline Testing](TESTING.md#how-to-test-diff-baseline-testing).

## [1.9.0] - 2026-10-01

### New Features

#### Bedrock Builder Module

- Added **AgentCore Harnesses** via a new top-level `harnesses` property: declarative, tool-using agents (model + system prompt + tools) deployed on AgentCore. Additive only - harnesses are created only when the property is set. See the [module README](packages/apps/ai/bedrock-builder-app/README.md) for sample configs and the full config surface.

#### EC2 Module

- Added a top-level `networkInterfaces` property for declaring elastic network interfaces (ENIs) with an optional fixed `privateIpAddress`, plus a per-instance `networkInterfaces` array that attaches them as secondary interfaces, so a proxy or NAT instance keeps an allowlistable private IP and MAC across instance replacement. Additive only — existing configs are unchanged. See the [module README](packages/apps/utility/ec2-app/README.md#network-interfaces) for the operational model, including the OS-level routing and failover you own.

#### Data Lake Module

- Added `additionalBucketKmsKeyArns` and per-bucket `additionalKmsKeyArns` to let buckets accept objects encrypted with keys the module did not create, so Glue jobs can write into a data lake split across several Data Lake modules. Both are optional; existing configs are unchanged. See the [module README](packages/apps/datalake/datalake-app/README.md#trusting-additional-kms-keys).

#### DataOps Project and SageMaker Project Modules

- Added **metadata form types** via a new `metadataForms` property on each SageMaker project (`sagemaker.project` in the DataOps Project module). Forms are defined declaratively by their fields (type, `required`, `searchable` modes, `glossaryId`), letting projects attach standardized, searchable metadata to assets across the domain. Form types are created only when the property is set, but redeploy the DataZone/SageMaker domain module first (see DataZone/SMUS Modules below), or the domain won't yet have granted form-type creation to the custom-resource role. See the [SageMaker Project module README](packages/apps/governance/sagemaker-project-app/README.md) for the config surface.

#### DataZone/SMUS Modules

- Added an optional `projectConfig` to authorization policies, which grants a policy to project members holding a given designation (rather than to a user or group) via a project grant filter. Optional; existing configs are unchanged.
- The domain custom-resource role now carries `datazone:CreateFormType`, `DeleteFormType` and `GetFormType`, and the domain gains a `CREATE_FORM_TYPE` policy grant, so projects can create form types. These are added unconditionally - existing domain deployments will see an IAM policy and policy-grant diff on the next deploy even when no project sets `metadataForms`.

#### Naming

- Added the `@aws-mdaa/namingEnforceInlinePolicies` opt-in context flag, which applies the MDAA resource naming convention to inline IAM policy names that CDK creates internally (e.g. via `role.addToPolicy()`) and to policies embedded in a role's `Policies[]`. Defaults to `false`; existing deployments are unaffected unless the flag is set. When enabled, standalone `AWS::IAM::Policy` renames are replaced by CloudFormation on the next deploy, while embedded role-policy renames are applied in place.

#### SageMaker Project Module

- Added **metadata form types** via a new `metadataForms` property on each project. Forms are defined declaratively by their fields (type, `required`, `searchable` modes, `glossaryId`), letting projects attach standardized, searchable metadata to assets across the domain. Form types are created only when the property is set, but redeploy the DataZone/SageMaker domain module first - see the DataZone/SMUS Modules entry above - or the domain won't yet have granted form-type creation to the custom-resource role. See the [module README](packages/apps/governance/sagemaker-project-app/README.md) for the config surface.

#### Role References

- Role references whose `arn` names another account are now granted by ARN in KMS key policies and in the bucket policies of the Data Lake, Athena Workgroup, Data Warehouse and Audit modules, instead of failing the deploy-time role lookup. The role must exist before deploy. `Upgrade impact:` such an `arn` was previously looked up by name in the deploying account, so a same-named local role that received the grant loses it. See [CONFIGURATION.md](CONFIGURATION.md#cross-account-role-references).
- Role references whose `arn` cannot name a role, meaning an ARN of a service other than IAM, a non-empty region segment, or an account which is not a twelve-digit ID (most commonly the empty region segment omitted, as in `arn:aws:iam:123456789012:role/name`), are now rejected at synth time with a message naming the reference. `Upgrade impact:` such an ARN could previously deploy, because the role was looked up by the name after the last `/`. Correct it before upgrading.

### Data Science/AI/ML Changes

#### Bedrock AgentCore Runtime Module

- Scoped the runtime execution role's workload access token permissions to the runtime's own workload identity, for least-privilege access. Existing deployments will see an in-place IAM policy update requiring no replacement.

### Bug Fixes

- Fixed `mdaa synth` failing when `account` and/or `region` are left as `default` and no AWS credentials are resolvable, which leaves them as unresolved CloudFormation pseudo-parameters that several code paths treated as literal strings: ECR container URI parsing, cross-account SSM lookup, resource name generation, and cdk-nag suppression matching.

- Fixed an ambient `AWS_REGION` (for example in AWS CodeBuild or AWS CloudShell) overriding the `region` configured in `mdaa.yaml`. `Upgrade impact:` where they differed, stacks move to the configured region as new stacks, and globally named resources such as IAM roles and S3 buckets conflict with those left behind.

- Fixed the role-resolution custom resource Lambda silently having no `logs:CreateLogStream` / `logs:PutLogEvents` permission. Its log-write grant was built from an uncapped name while `MdaaLambdaFunction` caps the function name at 64 characters, so once `org-env-domain-module` reached 52 characters the grant pointed at a log group that never existed. The grant now derives from the same capped function name. This is an in-place `AWS::IAM::Policy` update requiring no replacement, but affected deployments will see a policy diff even with `@aws-mdaa/namingEnforceInlinePolicies` unset.

- Fixed the DataOps Project module so data engineers can write to the `athena-results/` prefix in the project bucket, not just read it — their Athena queries could previously fail with `AccessDenied` when saving results. The grant also lets them overwrite and remove objects under that prefix; the bucket is versioned, so deletes leave a recoverable delete marker and permanent version deletion remains restricted to data admins. Existing deployments will see an in-place bucket policy update requiring no replacement.

### Removed

- **GAIA v1 removed** (fulfilling the removal target announced in 1.7.0): the `@aws-mdaa/gaia` and `@aws-mdaa/gaia-l3-construct` packages have been deleted. Deployments must use `@aws-mdaa/gaia-v2` and `@aws-mdaa/gaia-v2-l3-construct`, a re-architected GenAI backend that is **not** a drop-in replacement — there is no in-place upgrade. See [MIGRATION_TO_V2.md](packages/apps/ai/gaia-v2-app/MIGRATION_TO_V2.md) for the migration path. **Breaking change.**

## [1.8.1] - 2026-09-14

### New Features

#### Roles Module

- Added `webidentity:` trusted principal prefix enabling OIDC web identity federation for CI/CD providers (e.g. GitLab CI/CD, GitHub Actions). See the [roles-app README](packages/apps/governance/roles-app/README.md) for trust-policy details and required scoping conditions.

### Bug Fixes

- Fixed an eval injection vulnerability in the Health Data Accelerator (HDA) starter kit's AWS Glue jobs by safely parsing job parameters as JSON

- Fixed DataZone custom blueprint template staging being denied by the domain S3 bucket's SSE-KMS policy by encrypting the template copy with the domain KMS key

## [1.8.0] - 2026-08-28

### Changed

- **Terraform config now cascades child-over-parent** (`@aws-mdaa/cli`): when `terraform` keys are set at more than one level of the config hierarchy (global, domain, environment, module), the more specific level now wins. Previously the parent level won, which was inconsistent with every other cascaded field (`context`, `tag_config_data`, `custom_aspects`, `custom_naming`, `permissions_boundary_arn`). Projects that set the same `terraform.*` key — for example `terraform.override.*` — at both a parent and a child level will resolve to the opposite value than in 1.7.0, which can retarget Terraform state; re-check those configs before deploying.

### New Features

- **`mdaa init` CLI command** — scaffold new MDAA configuration projects from starter kits with interactive prompts, or enhance existing config directories with AI steering files, JSON schemas, and module documentation. Supports Kiro, Claude Code, and GitHub Copilot out of the box. Pins `mdaa_version` in the generated `mdaa.yaml` to ensure deploy uses the same version as the schemas.

- **`mdaa upgrade` CLI command** — upgrade `mdaa_version` in an existing project and refresh all `.mdaa/` assets (schemas, docs, steering). Old version directories are pruned automatically. Usage: `npx @aws-mdaa/cli@<new-version> upgrade`.

#### CLI

- **MDAA CLI - Windows Compatibility**: All shell commands are now generated using cross-platform utilities that emit the correct syntax for both POSIX and Windows (`cmd.exe`). Added `platform-utils.ts` module and cross-platform Node.js CLI entrypoints for Windows support.

#### HealthLake Module

- New `@aws-mdaa/healthlake` module: Amazon HealthLake FHIR R4 datastore with CMK encryption, least-privilege data-access IAM role, auto-derived Glue database metadata, optional Synthea preload, and optional SMART on FHIR authorization

#### Naming

- Added the `@mdaaIncludeEnvInSsmPath` opt-in flag, which enables deploying multiple MDAA environments to the same AWS account by including `env` in SSM parameter paths and CloudFormation export names. Defaults to `false`; enabling it on an existing deployment is **not backwards compatible** — see [packages/utilities/mdaa-naming/README.md](packages/utilities/mdaa-naming/README.md) for migration steps.

#### DataOps Project Module

- **S3 Lifecycle Policies** (`@aws-mdaa/dataops-project`, `@aws-mdaa/dataops-project-l3-construct`): Added optional `lifecycleConfiguration` to the dataops-project module, enabling S3 lifecycle rules on the project bucket for automated storage-class transitions, object expiration, incomplete-multipart upload cleanup, and noncurrent-version management. Each rule targets an optional key prefix (e.g. `temp/`, `athena-results/`, `data/`) so transient or cold data can be aged to cheaper storage independently. When omitted, the project bucket has no lifecycle rules (existing behavior preserved).
- **DataOps Project — Execution Role Permission Levels** (`@aws-mdaa/dataops-project`): `createReadWriteGrantsForProjectExecutionRoles` now accepts the case-sensitive permission-level strings `read`, `write`, and `super` in addition to boolean values. Boolean `true` remains equivalent to `write` and is fully backward compatible. The new `super` level grants ALTER and DROP on tables and DROP on the database, enabling ETL jobs that replace or recreate tables to run within infrastructure-as-code.

#### DataOps Job Module

- Added an optional `lineage` section (usable on jobs and templates) that emits OpenLineage events to an Amazon DataZone / SageMaker Unified Studio domain, mirroring the Glue console's "Generate lineage events" toggle. Requires Glue 5.0+ (enforced at synth). The module grants the job execution role the lineage permission it needs unless `lineage.manageExecutionRolePolicy` is `false` — see the [module README](packages/apps/dataops/dataops-job-app/README.md#datazone-data-lineage) for the grant details and prerequisites. Existing configurations are unaffected (backwards compatible).

#### DataOps Lambda Module

- Added an optional `queues` section creating CMK-encrypted standard or FIFO queues, each with a redrive dead letter queue. Functions consume a queue via `sqsEventSources` or produce to one via `queueUrlEnvironment`, and the queue permissions each direction needs are granted for you — see the [module README](packages/apps/dataops/dataops-lambda-app/README.md#sqs-queues-and-event-sources). Existing configurations are unaffected (backwards compatible).
- `sqsEventSources` and `queueUrlEnvironment` also appear on Bedrock Builder function definitions, which reuse this module's function config type. Bedrock Builder has no `queues` section, so leaving them unset is harmless, but setting either one fails synthesis with `references undefined queue "..." ... Available queues: none`.

#### DataOps MWAA Module

- New `@aws-mdaa/dataops-mwaa` module: Amazon Managed Workflows for Apache Airflow (MWAA) deployment with enterprise security — multiple named environments per module, KMS encryption (project or dedicated key), VPC isolation with a private web server by default, and execution roles created externally in the Roles module (as with Glue Jobs)
  - All Airflow component logging enabled at INFO minimum, with each component's log group pre-created with KMS encryption and two-year retention (configurable via `logRetentionDays`, `0` for infinite) instead of MWAA's never-expire default
  - Configurable scaling (workers, web servers, schedulers), Airflow config overrides, and maintenance window; per-environment access policy for web login and CLI
  - DataOps project integration via `projectName` for shared KMS key auto-wiring and Airflow artifacts under the project bucket's `airflow/<env-name>/` prefix

#### S3 Tables Module

- New `@aws-mdaa/s3-tables` module (with `@aws-mdaa/s3-tables-l3-construct` and `@aws-mdaa/s3-tables-constructs`): declaratively provisions Amazon S3 Tables (managed Apache Iceberg storage) following the MDAA `roles → accessPolicies → tableBuckets` configuration pattern.
  - **Table buckets, namespaces, and tables**: define Iceberg table buckets, namespaces, and tables via `tableBuckets`, with per-table `columns` (keyed map), `partitions` (identity/bucket/truncate/year/month/day/hour transforms), and `sortBy`.
  - **Encryption**: mandatory KMS encryption at rest — a dedicated customer-managed key is created per bucket, or an external key can be supplied via `kmsKeyArn`. Key usage is granted only to declared role IDs.
  - **Access control**: named `accessPolicies` map reader/writer/admin permission sets to logical roles, applied at bucket scope and optionally extended (additively) per table; table grants are additive and cannot narrow bucket access. Bucket policies are deny-by-default and every bucket and table policy enforces TLS.
  - **Maintenance**: optional per-bucket `maintenance` block for Iceberg compaction (`compaction.targetFileSizeMB`), snapshot management (`snapshots.minToKeep`, `snapshots.maxAgeHours`), and unreferenced file removal (`removeUnreferenced.afterDays`, `removeUnreferenced.keepNonCurrentDays`).
  - Resource ARNs and names are exported to SSM for cross-stack discovery. Ships with minimal and comprehensive sample configs, JSON schema validation, and documentation.

#### Data Lake Module

- **Cross-Account S3 Replication** (`@aws-mdaa/datalake`, `@aws-mdaa/datalake-l3-construct`, `@aws-mdaa/s3-constructs`): Added optional `replication` to each bucket, with independent default-off `outbound` and `inbound` blocks so MDAA can manage the sending side, the receiving side, or both. Omit `replication` for unchanged behavior. See the [module README](packages/apps/datalake/datalake-app/README.md#cross-account-replication) for the per-topology ownership boundaries.
  - `outbound.replicationRole` optionally references an existing role instead of MDAA creating one, which is what allows both ends of a pair to be MDAA data lakes: the receiving end must grant the role before the sending bucket is deployed, so the role cannot be one the sending stack creates. The role must be in the source bucket's account, checked at synth when the ARN is a literal. Replication permissions are attached to the role as a managed policy, so the same code path applies to a created and a referenced role.
  - At synth, a literal `destinationKmsKeyArn` is checked to be a key in `destinationAccount` and `destinationRegion`, and `inbound.sourceAccount` is required so a mistyped `sourceReplicationRoleArn` fails the build rather than granting an unintended account.
  - `outbound.deleteMarkerReplication` (default false, matching S3) controls whether a delete here also hides the object at the destination; the replication role is granted `s3:ReplicateDelete` only when it is enabled.
- **Data Lake Parameter Sharing** (`@aws-mdaa/datalake`, `@aws-mdaa/datalake-l3-construct`, `@aws-mdaa/s3-constructs`, `@aws-mdaa/kms-constructs`): Added optional module-level `shareParametersWithAccounts`, which RAM-shares the SSM parameters published by the data lake's KMS key and buckets with the listed accounts, so a deployment in another account can resolve identifiers it cannot know in advance - a KMS key ARN contains an AWS-generated key id, and bucket names are hash-truncated past 63 characters. Shared parameters move to the Advanced tier, which RAM requires and AWS bills; omitting the field leaves every parameter Standard-tier and unshared. Both accounts must be in the same region, since a parameter is resolved in the region of the stack reading it. `MdaaBucketProps` and `MdaaKmsKeyProps` gained an optional `tier`, so those constructs can publish their parameters in a chosen tier.

#### Roles Module

- **Cross-Account Role Parameter Sharing** (`@aws-mdaa/roles`, `@aws-mdaa/roles-l3-construct`): Added optional per-role `shareParametersWithAccounts`, which RAM-shares that role's generated-role ARN and id parameters with the listed accounts, so a deployment elsewhere can reference the role without reconstructing its name - which it cannot do reliably, since MDAA truncates a name at 64 characters with a hash. Shared parameters move to the Advanced tier, which RAM requires and AWS bills; roles without the field are unaffected. Sharing exposes the ARN and id only and grants no ability to assume the role. Reader and publisher must be in the same region.

#### Athena Workgroup Module

- **S3 Lifecycle Policies** (`@aws-mdaa/athena-workgroup`, `@aws-mdaa/athena-workgroup-l3-construct`): Added optional `lifecycleConfiguration` to the athena-workgroup module, enabling S3 lifecycle rules on the workgroup results bucket. Rules without an explicit prefix are automatically scoped to the `athena-results/` prefix; rules with an explicit prefix are applied as-is. When omitted, the results bucket has no lifecycle rules (existing behavior preserved).

#### Lake Formation Settings Module

- **S3 Tables Analytics Integration** (`@aws-mdaa/lakeformation-settings`): Added optional `s3TablesIntegration` to automate the S3 Tables "Enable integration" action, creating the `s3tablescatalog` Glue catalog so S3 table buckets are queryable from AWS analytics services (Athena, Redshift, EMR, QuickSight). Opt-in, idempotent, and left in place on stack delete unless `removeOnDelete: true`.

#### QuickSight Account Module

- **Scoped Resource-Access Policies** (`@aws-mdaa/quicksight-account`, `@aws-mdaa/quicksight-account-l3-construct`): Added optional `customerManagedPolicies` to `resourceAccessRolePermissions`, allowing existing customer-managed policies to be attached to the QuickSight resource-access role (`aws-quicksight-service-role-v0`) for scoped least-privilege grants. When omitted, only the configured AWS-managed policies are attached (existing behavior preserved).

#### Audit Trail Module

- **Non-S3 Data Events** (`@aws-mdaa/audit-trail`, `@aws-mdaa/audit-trail-l3-construct`): Added optional `dataEventSelectors` to each trail, capturing CloudTrail data events for any supported `resources.type` — `AWS::BedrockAgentCore::Runtime`, `AWS::Lambda::Function`, `AWS::DynamoDB::Table` — rather than S3 only. Each entry takes a required `resourceType` plus optional `resourceArns` (prefix-matched, to control cost) and `readWriteType`; CloudTrail allows one resource type per selector, so several types means several entries. This makes the trail prerequisite for the AgentCore Runtime module's `eventBridgeAlerts` expressible in config.
- **`dataEventSelectors` is mutually exclusive with `eventSelectors`** (`@aws-mdaa/audit-trail`): the two render CloudTrail's advanced and basic selector styles respectively, and a trail accepts only one style. Setting both now fails at synth; split them across separate trails. Also set `includeManagementEvents: true` when a trail carrying data selectors should still capture control plane calls such as `UpdateAgentRuntime` — advanced selectors replace a trail's defaults outright, so it otherwise captures none.

### Data Science/AI/ML Changes

#### Bedrock Builder Module

- Added AgentCore Gateway orchestration via new top-level `gateways` and `gatewayTargets` configuration properties: deploy compliant AgentCore Gateways (MCP servers) with Lambda tool targets and REQUEST/RESPONSE interceptors, reusing the shared `lambdaFunctions` pool via `generated-function:<name>` references. Upgrade impact: additive only — created only when the new properties are set; existing configurations are unaffected.

#### Bedrock AgentCore Gateway Constructs

- Added `@aws-mdaa/bedrock-agentcore-gateway-l3-construct`: an L3 construct that deploys a compliant AgentCore Gateway with always-on customer-managed KMS encryption, CUSTOM_JWT/AWS_IAM inbound authorization, scoped execution-role policies, and a CMK-encrypted audit-log-delivery pipeline.
- Added `MdaaAgentcoreGateway` and `MdaaAgentcoreGatewayTarget` L2 constructs (`@aws-mdaa/bedrock-constructs`) for the gateway and its tool targets (Lambda tool sources with inline or S3 tool schemas).

#### Bedrock AgentCore Runtime Module

- Added optional `authorizerConfiguration.customJwtAuthorizer.cognito` to have MDAA create the Cognito user pool and app client issuing the runtime's JWTs, composing the discovery URL and audience itself. Exactly one of `discoveryUrl` or `cognito` is now required; existing configurations are unaffected. Two defaults to know before deploying: **MFA is required**, so each user registers a TOTP authenticator before their first token, and the pool is **retained** when the stack is deleted. See the [module README](packages/apps/ai/bedrock-agentcore-runtime-app/README.md#inbound-authorization).
- Added optional `networkConfiguration.vpcEndpoint` to create the AgentCore interface VPC endpoint with Private DNS, an app-SG-scoped security group, and an invoke-only endpoint policy. Opt-in; required for `enforceVpcOnly` to be satisfiable. Also corrects the documented endpoint service name from `bedrock-agent-runtime` to `bedrock-agentcore`. See the [module README](packages/apps/ai/bedrock-agentcore-runtime-app/README.md#aws-service-endpoints).
- Added optional `alarms` configuration for CloudWatch alarms on the AgentCore error-rate and throttle-count metrics, notifying an existing or module-created CMK-encrypted SNS topic, with `notificationEmails` to subscribe operators. Opt-in. See the [module README](packages/apps/ai/bedrock-agentcore-runtime-app/README.md#cloudwatch-alarms).
- Added optional `eventBridgeAlerts` configuration for EventBridge rules alerting on AgentCore CloudTrail events (auth failures, out-of-band configuration changes), with optional customer-supplied remediation. Requires a trail logging the matched events. See the [module README](packages/apps/ai/bedrock-agentcore-runtime-app/README.md#eventbridge-alerting).
- Agent spans now route to the runtime's own log group instead of the account-shared `aws/spans` group, inheriting the module's CMK encryption, retention, and PII masking. Opt out with `UNIFIED_TRACES_DESTINATION_ENABLED: 'false'`. **Upgrade impact:** requires `aws-opentelemetry-distro>=0.18.0` in the container image, and creates a new runtime version on deploy. See the [module README](packages/apps/ai/bedrock-agentcore-runtime-app/README.md#observability--tracing).

### General Changes

- **Build and versioning consolidated onto nx; `lerna` removed.** Task orchestration now uses `nx run` / `nx run-many`, workspace enumeration uses `npm query`, and the release version bump uses `semver`. `lerna.json` is deleted — **`package.json` is now the single version source of truth**. Repoint any local tooling that read the version from `lerna.json`.

### Bug Fixes

- Standardized validation of CLI config fields, giving earlier and clearer errors for malformed values. Config values passed to the CDK and Terraform commands the CLI runs are now preserved intact, so values containing spaces, quotes, or other special characters (including Terraform `-var` values, which were previously corrupted) reach those commands unchanged.
- Fixed `enforceVpcOnly` not restricting same-account SigV4 callers (1.7.0 regression): the `Allow`-only resource policy could not deny an IAM caller its identity policy already authorized, so out-of-VPC SigV4 invocation succeeded (JWT/OAuth callers were correctly blocked). The policy now adds explicit `DenyWrongVpc`/`DenyNoVpc` statements and covers all invoke variants via `bedrock-agentcore:InvokeAgentRuntime*`. Breaking change: out-of-VPC IAM invocations that previously succeeded are now denied.
- Fixed the MDAA CLI's local deploy build so it no longer triggers nx's interactive "Install Nx Console?" editor-extension prompt. When a module is built from a local checkout (e.g. via `bin/mdaa`), the build now runs with the nx daemon disabled, which suppresses the prompt without affecting build output.
- Fixed release-packaging enumerating workspaces from the installed `node_modules` tree instead of the committed lockfile, which could silently omit newly added packages from `npm pack` (and therefore from a release) when the packaging job's restored cache predated them. Enumeration now reads the lockfile and the job fails if it resolves no workspaces or produces no tarballs.
- Fixed the release version bump silently falling back to a patch increment when `VERSION_BUMP_LEVEL` was not one of `major`/`minor`/`patch`. Invalid values are now rejected, and a prerelease build additionally asserts the computed version carries the requested `-alpha`/`-beta`/`-rc` identifier.
- Fixed `installer/package-lock.json` not being version-bumped by the release scripts. The installer is a standalone package outside the npm workspace graph, so its lockfile was never updated alongside `installer/package.json` and the two drifted permanently out of sync. The bump now sets the version absolutely rather than pattern-matching the previous one, so it cannot rewrite an unrelated dependency pinned at the same version number.
- Fixed the release version bump silently skipping any package whose version had already drifted, leaving it stuck permanently. The bump now verifies every workspace package and the installer reached the new version, and fails the release if any did not.
- Fixed AWS Glue jobs created by `@aws-mdaa/dataops-job` not appearing in Amazon SageMaker Unified Studio (SMUS). SMUS associates a Glue job with its project via the `AmazonDataZoneProject` resource tag, which the module never applied. `@aws-mdaa/dataops-job` now applies that tag when the new opt-in `applySagemakerProjectTag` flag is set to `true` — so with `applySagemakerProjectTag: true`, jobs created by `dataops-job` show up in SageMaker Unified Studio under **Data analytics → Data processing jobs**. (`@aws-mdaa/dataops-project` publishes the DataZone project ID to SSM to support this.)

## [1.7.0] - 2026-07-16

### New Starter Kits

- **GenAI GAIA Chatbot** — RAG chatbot backend with document search, auth, and streaming API
- **Lakehouse Analytics** — End-to-end lakehouse spanning data lake, governance, dataops, and consumption (Athena + Redshift QuickSight data sources) with sample ETL/crawler dataops and a full deploy walkthrough
- **Minimal** — Starting point for custom configurations with base governance
- **MLOps Platform** — Automated train → deploy → monitor pipeline for ML models

### Starter Kit Changes

- Renamed `genai_accelerator` → `genai_foundation`
- Renamed `governed_lakehouse` → `datazone_governed_lakehouse`
- Standardized READMEs across all starter kits
- Removed top-level `sample_blueprints/` and `sample_configs/` directories. Equivalent examples are available in the [external sample configurations repository](https://github.com/aws-samples/sample-config-modern-data-architecture-accelerator).
- Renamed `sample_code/` → `sample_customizations/`

### New Features

#### DataOps Aurora Module

- New `@aws-mdaa/dataops-aurora` module: Aurora Serverless v2 cluster deployment with enterprise security
  - Supports multiple named PostgreSQL clusters per module (MySQL planned)
  - Config schema with top-level `postgresql` category object and named cluster maps
  - KMS encryption (project key or dedicated shared key), VPC isolation, enhanced monitoring
  - IAM database authentication, CloudWatch log exports, automatic admin password rotation
  - Per-cluster access managed policy with `rds-db:connect`, `rds:Describe*`, and Secrets Manager access
  - Top-level `dataAdminRoles` for cross-cluster admin access, per-cluster `clusterAccessRoles`

### DataOps Module Changes

#### DataOps Job Module

- Expanded the supported `workerType` values beyond `Standard`, `G.1X`, and `G.2X` to include the larger general-purpose G family (`G.4X`, `G.8X`, `G.12X`, `G.16X`) and the memory-optimized R family (`R.1X`, `R.2X`, `R.4X`, `R.8X`) for demanding and memory-intensive ETL workloads. Existing configurations are unaffected (backwards compatible). Note: `G.12X`, `G.16X`, and all R types require a compatible Glue version and regional availability; incompatible combinations surface as CloudFormation deploy-time errors rather than at synth.

### Data Science/AI/ML Changes

#### Bedrock AgentCore Runtime Module

- Fixed `GetAgentAccessToken` IAM statement to use `workload-identity/*` instead of the `hosted_agent_*` prefix so the runtime can resolve its own workload identity (name is derived from `AgentRuntimeName`)
- Added optional `allowedModelArns` configuration parameter to scope execution role Bedrock model invocation permissions to specific model ARNs for least-privilege access
- Added optional `enforceVpcOnly` configuration to restrict JWT/OAuth callers to VPC-only invocation via an auto-generated resource-based policy
- Added optional `networkConfiguration.vpcId` field (required when `enforceVpcOnly` is true) to identify the VPC for the resource policy condition
- Added new `@aws-mdaa/agentcore-shared` package for shared AgentCore construct utilities (reusable by future Gateway module)
- Added built-in log data protection: customer-managed KMS encryption and CloudWatch Data Protection PII masking are now always applied to the service-created runtime log groups on every deployment. A built-in comprehensive set of PII identifiers (email addresses, credit card numbers, SSNs, names, addresses, US phone numbers, IP addresses) is always masked. Upgrade impact: existing deployments will gain a new KMS key, a Data Protection policy, and a log-protection custom resource on next deploy.
- Added optional `dataProtection.additionalIdentifiers` configuration to mask additional AWS-managed data identifiers on top of the built-in set. This field is additive only and cannot reduce the built-in masking baseline. Breaking change: replaces the previous `dataProtection.enabled`/`dataProtection.identifiers` configuration — protection is no longer opt-in and the identifier list can no longer be narrowed. Existing configs using the old keys will be silently ignored; remove them to avoid confusion.
- Added optional `logRetentionDays` configuration to set CloudWatch Logs retention on the runtime log groups (defaults to 30 days)
- Migrated to typed `CfnRuntime`/`CfnRuntimeEndpoint` constructs for compile-time validation of property names/shapes. Logical IDs unchanged. Upgrade impact: existing runtimes will gain standard MDAA stack tags on next deploy — in-place tag update with no resource replacement.

#### Bedrock Builder Module

- Added SSM parameters and CloudFormation outputs identifying deployed resource IDs, making them discoverable for downstream consumers: Bedrock Agent (id, ARN, alias id), Aurora PgVector vector store (cluster endpoint and secret name), OpenSearch Serverless collection (id, ARN), and the OpenSearch Serverless VPC endpoints. Upgrade impact: additive only — new SSM parameters and stack outputs appear on the next deploy; no existing resources are modified.

#### RDS Constructs

- `MdaaAuroraPgVector`: the default engine version is now `16.13`, as `16.6` has reached the end of support.

### Data Analytics Changes

#### QuickSight Namespace Module

- Added an optional `enableEmailSyncing` flag (default `false`) to each federation configuration. When enabled, the SAML federation role trust policy also grants `sts:TagSession`, scoped by conditions to only the `Email` session tag. This enables QuickSight email syncing for federated users.

#### QuickSight Account and Project Modules

- Added optional `resourceAccessRolePermissions` to grant the QuickSight resource-access role (`aws-quicksight-service-role-v0`) the AWS-managed policies and S3/KMS access its data sources need; the `quicksight-account` module owns the role while `quicksight-project` attaches data-source-specific grants.
- Added optional `secretsManager` authentication for data sources in the `quicksight-project` module.

### Governance Module Changes

#### Audit Trail Module

- Added optional `eventSelectors` configuration to scope CloudTrail S3 data event capture to specific buckets and key prefixes instead of logging all S3 data events account-wide. Each selector accepts a `bucketName` (or SSM parameter reference) and an optional `objectPrefix`. When omitted, the existing behavior (capture all S3 data events) is preserved.
- Added a new `trails` configuration property accepting a map of named trail configurations. Each key becomes the trail's resource name segment, enabling multiple independent trails with separate S3 destinations, KMS keys, and event selectors in a single deployment. The existing `trail` property is now deprecated — migrate to `trails` with a key of `'s3-audit'` for equivalent behavior. Both properties can coexist during migration.

### Utility Module Changes

#### EC2 Module

- Added optional `rules` configuration to authorize additional ingress/egress rules on pre-existing (externally-owned) security groups referenced by id (supports `ssm:` references). Unlike `securityGroups`, it creates no security group; each rule renders to a standalone `SecurityGroupIngress`/`SecurityGroupEgress` resource, enabling connectivity between two security groups owned by different modules without a circular cross-stack dependency.

#### CLI

- Module deployment hook commands now resolve `{{context:<key>}}` references against the module's effective context.
- The `mdaa` CLI now validates `--domain`, `--env`, and `--module` filter values against the loaded config and fails fast with an error listing the unknown value(s) and the valid options, instead of silently matching nothing.

### Core Framework Changes

- **Naming**: Added `MdaaResourceType` enum and `withResourceType()` method to `IMdaaResourceNaming` interface, enabling custom naming modules to inject service-type abbreviations of the implementer's choosing into resource names (the abbreviations themselves are not produced by the enum). The default implementation is unchanged — no impact on existing deployments.

### Deprecations

- **GAIA v1 removal target set to v1.9.0**: `@aws-mdaa/gaia` and `@aws-mdaa/gaia-l3-construct` (GAIA v1), deprecated in favor of `@aws-mdaa/gaia-v2` and `@aws-mdaa/gaia-v2-l3-construct`, now have a firm removal target of **v1.9.0**. Previously the removal was documented only as "a future release". v1 remains published and functional for existing deployments until then and will not receive new features. See [MIGRATION_TO_V2.md](packages/apps/ai/gaia-v2-app/MIGRATION_TO_V2.md) for migration guidance.
- **Bedrock Agent module deprecation**: `@aws-mdaa/bedrock-agent-l3-construct` is deprecated, as the Amazon Bedrock Agents service will no longer be open to new customers starting on July 30, 2026. Existing customers can continue to use the service as normal. We will support similar capabilities in the next release.
- **SageMaker Ground Truth and Model Monitoring modules deprecation**: `@aws-mdaa/sagemaker-ground-truth` and `@aws-mdaa/sagemaker-model-monitoring` (apps, their `-l3-construct` L3 constructs, and the `MdaaGroundTruth`/`MdaaModelMonitor` L2 constructs) are deprecated, as SageMaker Ground Truth, Model Monitor, and Clarify entered maintenance mode on July 30, 2026 and are no longer open to new customers. This is a **non-breaking** deprecation — existing deployments continue to work. For Model Monitor/Clarify a replacement solution is targeted for the next release; Ground Truth has no managed AWS replacement. See the [Ground Truth](packages/apps/ai/sagemaker-ground-truth-app/README.md) and [Model Monitoring](packages/apps/ai/sagemaker-model-monitoring-app/README.md) module READMEs for the deprecation mechanism, replacement direction, and migration guidance.

### General Changes

- **aws-cdk-lib upgrade to 2.258.0**: `aws-cdk-lib` has been updated from 2.192.0 to 2.258.0. This version removes the `lambda.Runtime.PYTHON_3_13` enum value and upgrades it to `Runtime.PYTHON_3_14`. Any MDAA config that references `python3.13` as a Lambda runtime must be updated to `python3.13t` (thread-based) or another supported runtime (e.g., `python3.14`).
- Updated dependencies to address CVEs (`cryptography`, `requests`, `yaml`, `fast-xml-parser`, `follow-redirects`, `tmp`, `pytest`)

### Bug Fixes

- Added allowlist validation of `region` (`^[a-z0-9-]+$`) and `account` (12-digit) config values before they are interpolated into CLI shell commands, at both config-parse time (for concrete values) and after reference resolution. Dynamic references (`{{...}}`) and the `default` sentinel are unaffected.
- Fixed intermittent deployment failures caused by concurrent `AWS::DataZone::Owner` creation triggering DynamoDB transaction collisions (`Transaction cancelled ... ConditionalCheckFailed ... AlreadyExists`). `CfnOwner` resources that target the same domain unit are now chained sequentially via CloudFormation `DependsOn`, eliminating the race; owners on different domain units remain parallel. The chain order is derived from the owner construct id, so reordering a config's owner list produces no template change.
- Fixed cross-account SMUS deploy failure in DataZone v2 domain config handler due to insufficient IAM authorization after recent AWS service update
- Fixed DataOps Project cross-account resource link creation (one resource link per account)
- Fixed missing KMS encryption on Data Warehouse cluster events SNS topic
- Fixed GAIA v2 REST API missing per-method and per-user throttling
- Fixed GAIA v2 REST API pagination tokens to be opaque and versioned
- Fixed GAIA (v1) CDK synth failure caused by unsuppressed `IAMNoInlinePolicy` (NIST/HIPAA/PCI) findings on the CDK-managed S3 bucket-notifications handler for the RAG data-import upload bucket
- Fixed `AmazonBedrockKnowledgeBase` environment deployment failing with `No matching security policy of encryption type found for collection name: bedrock-ide-<env-id>` by pre-creating the AOSS encryption policy with the correct `collection/bedrock-ide-*` wildcard and tooling CMK on both the primary and associated (cross-account) accounts

## [1.6.0] - 2026-05-22

#### Generative AI Accelerator v2 Module

- New `@aws-mdaa/gaia-v2` app and `@aws-mdaa/gaia-v2-l3-construct` providing an authenticated GenAI chatbot platform; successor to `@aws-mdaa/gaia`
- AppSync Events API for real-time bidirectional streaming, fronted by Cognito User Pool authentication with optional external OIDC (e.g., Entra ID)
- Pluggable data source model — exactly one of Bedrock Knowledge Base RAG, direct Bedrock model invocation with streaming, or customer-provided Lambda
- Optional client and admin CloudFront UIs with custom-domain and ACM certificate support
- Chat history, feedback, and service-interruption banner backed by KMS-encrypted DynamoDB tables
- WAF protection (regional and global), VPC-attached Lambda execution, and synth-time validation of misconfigurations

#### SageMaker Ground Truth Module

- New `@aws-mdaa/sagemaker-ground-truth` app for automated, continuous data labeling pipelines
- EventBridge + SQS + Step Functions architecture for continuous S3 ingestion to batched labeling jobs
- SageMaker Feature Group integration for persisting labeled data
- Optional verification labeling job with automatic re-queue of rejected items
- Configurable EventBridge Scheduler triggers, DLQ with CloudWatch alarms

#### SageMaker MLOps Module

- New `@aws-mdaa/sagemaker-mlops` app for training, deployment, batch inference, and monitoring pipelines
- New `@aws-mdaa/sagemaker-endpoint` app for deploying SageMaker model endpoints
- Generic `buildPolicies` configuration for attaching custom IAM policies (managed policy ARNs or inline policy documents) to CodeBuild pipeline roles, with optional CDK Nag suppressions
- Registry authentication for CodeArtifact, Artifactory, GitLab, etc. is now handled entirely in user buildspecs
- Optional CodeArtifact integration alongside public npm support

#### SageMaker L2 Constructs

- Added `MdaaSageMakerProjectTemplate`, `MdaaGroundTruth`, and `MdaaModelMonitor` for ML lifecycle management

### Data Science/AI/ML Changes

#### Data Science Team Module

- Added optional MLflow tracking server configuration to the team's SageMaker Studio domain for experiment tracking
- Added per-user JupyterLab space provisioning via the new `jupyterLab` configuration

#### Bedrock AgentCore Runtime Module

- Added `enableTransactionSearch` configuration parameter to optionally skip X-Ray Transaction Search Config creation when the resource already exists
- Added `protocolConfiguration` configuration parameter for runtime protocol selection
- Removed unneeded resource policy from the runtime construct

#### RDS Constructs

- `MdaaAuroraPgVector`: engine version is now configurable via the `engineVersion` prop (default `16.6`). The default is provided for backward compatibility but is not maintained long-term — explicitly set the engine version to avoid future breakage
- `MdaaRdsServerlessCluster`: reader instance count is now configurable via the `numberOfReaderInstances` prop (default `1`)
- `BedrockKnowledgeBase` L3 construct: `engineVersion` from vector store config is now passed through to the Aurora PgVector cluster

### DataOps Module Changes

#### Data Quality Module

- Added multi-source support for rulesets — each ruleset can specify Glue, S3, or Redshift as its data source via a `source` block, with metadata published to SSM for downstream DQ evaluation jobs
- Added recommendation-based rulesets via `recommendationRunId`, delegating rule generation to Glue DQ recommendations
- Added dynamic target discovery via `dynamicTargets` for runtime dataset enumeration by DQ evaluation jobs
- Added `smusPublishing` configuration for publishing data quality metrics to SageMaker Unified Studio (DataZone)
- Added `smusAssetId` per-ruleset field for mapping DQ results to DataZone assets

#### DataOps Job Module

- Added pre-built data quality evaluation scripts (`dq-main.py`, `dq_config.py`, `smus.py`) enabling deployment of a working DQ evaluation Glue job without writing any code

#### DMS Constructs

- Added `expectedBucketOwner` support to S3 endpoint settings for cross-account bucket protection

### Data Lake Changes

- Added optional S3 Storage Lens support — enable via `storageLensEnabled`
- Added optional CORS support — configure via `corsRules`

### Data Analytics Changes

#### Data Warehouse Module

- Added `multiAz` (multi-AZ high availability) and `backupRegion` (cross-region snapshot copy) configuration options
- Added `publicAccessBlockManagedExternally` option to skip the explicit `BlockPublicAccess` setting on S3 buckets; settable globally via CDK context (`@aws-mdaa/publicAccessBlockManagedExternally: true`) or as a per-module property
- Fixed type for `parameterGroupParams` configuration

### Governance Module Changes

#### DataZone/SMUS Modules

- Added simplified `authorizations` interface for domain and domain unit configuration, supporting `projectCreators`, `eligibleProjectMembers`, `domainUnitCreators`, `glossaryCreators`, and `environmentCreators` as a concise alternative to full `authorizationPolicies` objects
- `authorizationPolicies` and `authorizations` are now supported at the root domain level (`BaseDomainProps`), not just on individual domain units
- Domain owners (users, groups, and associated account CDK users) now automatically receive version-aware project creation authorization policies in addition to `ADD_TO_PROJECT_MEMBER_POOL`
- Deprecated `allowAllUsers`, `allowedUsers`, and `allowedGroups` on domain units in favor of `authorizations.eligibleProjectMembers` or `authorizationPolicies`. Switching from these deprecated properties requires a two-step migration: first remove the deprecated properties and deploy, then add the new configuration and redeploy. A single-step migration will produce `PolicyGrant` conflicts.

#### Account-Level Modules

- Glue Catalog, LakeFormation Settings, Macie Session, and QuickSight Account modules now create a static SSM parameter (`/account-module-lock/<module-name>`) that prevents multiple deployments of the same module to a single AWS account

#### Roles Module

- Added optional `additionalTrustedActions` for the role primary principal, allowing extra actions like `sts:TagSession` to be added to the trust policy

### Utility Module Changes

#### CLI

- Added optional permission boundary name input to apply an IAM policy as permission boundary to all IAM roles

### Deprecations

- `@aws-mdaa/gaia` and `@aws-mdaa/gaia-l3-construct` (GAIA v1) are deprecated in favor of `@aws-mdaa/gaia-v2` and `@aws-mdaa/gaia-v2-l3-construct`
  - v1 packages remain published and functional for existing deployments but will not receive new features
  - v1 packages will be removed in a future major release
  - v2 is a re-architected GAIA backend (Cognito, AppSync Events, CloudFront) and is not a drop-in replacement. See [MIGRATION_TO_V2.md](packages/apps/ai/gaia-v2-app/MIGRATION_TO_V2.md) for guidance

### General Changes

- Every app module now includes `sample-config-minimal.yaml` and `sample-config-comprehensive.yaml` with full schema coverage, inline documentation, and template variables for portability
- All app module READMEs follow a consistent structure with architecture overview, configuration reference, and ordered sample config sections
- Replaced Jest snapshot and synth tests with CDK diff-based baseline testing across all app modules, using the CDK toolkit's semantic diff engine to detect resource changes
- Updated dependencies to address CVEs (`pyjwt`, `ts-jest`, `lodash`, `ajv`, and others)

### Bug Fixes

- Fixed IAM Policy cross-stack collision in `dataops-job` and `sm-studio-domain` caused by `BucketDeployment` adding inline policies to imported roles
- Fixed construct ID collision when multiple security groups are defined in a DataOps project
- Fixed model deploy stage IAM policy size overflow in SageMaker MLOps by separating account role responsibilities
- Fixed `MdaaSqsQueue` mis-spelled `encyption` property that prevented the explicit KMS encryption mode from being applied
- Fixed missing ECR permissions in Bedrock AgentCore Runtime when `containerUri` configuration parameter is used
- Fixed SageMaker AI Domain updates failing with "resource already exists" when only mutable settings (default user settings, domain settings) change. Note: changing immutable properties (`AuthMode`, `DomainName`, `KmsKeyId`, `VpcId`) still requires manual domain recreation
- Fixed 403 `PROJECT_CREATE_FAILED` error in same-account DataZone deployments by granting `CREATE_PROJECT` / `CREATE_PROJECT_FROM_PROJECT_PROFILE` and `ADD_TO_PROJECT_MEMBER_POOL` authorization policies to the cfn-exec role and data-admin role on the root domain unit
- Fixed DataZone SageMaker domain child stack not inheriting parent account and region, which caused failures in cross-account deployments
- Fixed DataZone environment naming to use the naming helper with `maxLength` enforcement
- Fixed unique-environment generation in SageMaker projects when the user supplies tooling
- Fixed Lambda Alias `CurrentVersion` no longer being incorrectly flagged by CDK diff baseline testing
- Fixed SageMaker endpoint construct using a non-fixed model name to avoid update conflicts
- Fixed LakeFormation Settings SSO application ARN failing in Control Tower / delegated-admin IdC setups by no longer hardcoding the data platform account ID

## [1.5.0] - 2026-03-13

### New Features

#### SageMaker Unified Studio Domain and Blueprints Module

- Added support for enabling and configuring managed blueprints
  - Added standard Tooling and LakeHouse (Glue Database) blueprint configurations, including creation of all required Tooling resources
  - Compliance-related Tooling parameter overrides (VPC connectivity, KMS encryption, role permissions) are automatically applied
- Any MDAA module can also be deployed as a custom SageMaker Unified Studio blueprint
  - Can be created from local CloudFormation templates or URLs
- Added granular authorization policies for domain units
- Streamlined domain configurations, using standard module SSM parameter lookups by default
  - Glue Catalog KMS key ARN is now optional for associated accounts; RAM-shared SSM parameter used by default

#### SageMaker Unified Studio Project Profiles and Projects Module

- Project profiles support target accounts, deployable environments, reusable environment templates, and parameter overrides
- Projects can be assigned to domain units with configurable ownership and membership
- Existing Glue databases can be imported as data sources
- Projects can be deployed in the domain account or in associated accounts

#### Glue Catalog Settings Module

- Glue Catalog KMS key SSM parameters are now automatically shared to consumer accounts via AWS Resource Access Manager (RAM)

#### Lake Formation Settings Module

- Added trusted account configuration for cross-account DataZone/SageMaker Unified Studio integration

### Governance Module Changes

#### DataZone Domain Module

- Streamlined domain configurations, using standard module SSM parameter lookups by default
  - Glue Catalog KMS key ARN is now optional for associated accounts
  - RAM-shared SSM parameter used by default
- Added granular authorization policies for domain units

### DataOps Module Changes

- All DataOps modules can now be deployed independently without a DataOps Project
  - `projectName` config parameter is now optional
  - Project resources can be directly specified in module configs when not using a DataOps Project

#### DataOps Project Module Changes

- Glue Catalog KMS key configuration now defaults to standard SSM parameter when not explicitly specified
- Glue Crawlers can be automatically created for project-created Glue Databases
- SageMaker Unified Studio projects can be created with DataOps projects
  - SMUS/DataZone data sources can be automatically created for project-created Glue Databases
  - Project admin, data engineer, and execution roles can be added as SMUS/DataZone project members

### OpenSearch Module Changes

- Added SAML-based authentication for enterprise identity federation

### Data Science/AI/ML Changes

- `BedrockKnowledgeBaseL3Construct` now creates fewer policies for `MdaaRdsDataResource`; resource manages its own policy statements internally and can be deployed independently
- Bedrock Builder data sources now publish SSM parameters identifying their IDs

### Utility Module Changes

#### SFTP Server Module

- Added optional `securityPolicyName` configuration for Transfer Family SFTP server, enabling deployment in regions that do not support FIPS security policies (e.g., eu-west-1)

### General Changes

- Added `useStaging` CLI parameter to force modules to deploy in config-defined order instead of using staging values from module packages
- Added `--cdk-out`, `--baseline`, and `--diff-out` CLI flags for comparing CloudFormation templates against stored baselines without requiring AWS deployment
- Added `!include` tag support for referencing external files in YAML configurations
- Added simplified SSM parameter scope prefixes: `ssm-org:`, `ssm-domain:`, and `ssm-env:`
- Added `blueprint:` prefix for referencing SSM parameters created by SageMaker Unified Studio blueprints
- Added variable placeholders support in predeploy and postdeploy hook commands
- CLI now validates `-d`, `-e`, and `-m` filter values upfront, including environment templates, and errors if they don't match any configured domains, environments, or modules
- Simplified installer stack by removing CodePipeline/S3 source and CodeStar ARN requirements, running `mdaa` directly from npmjs.org
- Starter kit configurations moved to [starter_kits](starter_kits); examples now on [AWS Samples](https://github.com/aws-samples/sample-config-modern-data-architecture-accelerator)
- Improved config schema documentation
- Improved README content and sample module configs
- Renamed remaining `@aws-caef` references to `@aws-mdaa`

### Bug Fixes

- Fixed deployment failures in accounts with SCPs that deny `logs:DeleteRetentionPolicy` by preventing CDK's `LogRetention` custom resource from being created in stacks that use `MdaaLambdaFunction`
- Fixed `LogRetention` custom resource interfering with metric filters and log insights queries
- Tightened IAM permissions and added pre-deployment suppression review TODOs in starter kits

## [1.4.0] - 2026-01-30

### New Features

- Users can now add CloudWatch observability features to Lambda Functions
- New Bedrock AgentCore Runtime app enables users to create secure agentic applications with minimal MDAA configuration
- New Glue Data Quality app allows users to define and apply AWS Glue Rulesets to tables
- Improved MDAA configuration context fields by allowing lists and objects in addition to strings and numbers
- LakeFormation users can now apply Tag-Based Access Control
- Updated lodash and urllib3 package versions to address security vulnerabilities

### Bug Fixes

- Fixed cross-account LakeFormation issues when regions are not the same across accounts
- Fixed deployment failures of VPC Endpoints when bedrock builder knowledge base uses OpenSearch Serverless on different VPCs
- Fixed `jsii` issues by ensuring all packages contain jsii in its npm package tarball
- Fixed Glue job scenario where additional scripts aren't appearing in the correct configuration
- Fixed bedrock builder knowledge base bug where the number of policies per role can unnecessarily exceed the AWS limit

## [1.3.0] - 2025-11-24

### General Changes

- Updated CDK version to 2.220.0
- Updated CDK Nag to 2.37.55
- Enhanced build pipeline configuration and dependency management
- Added additional checks and automation for NPM publishing
- Improved testing framework and snapshot management
- Added architecture diagrams for resources deployed by applications
- Fixed build and test pipeline log limits issue
- Updated package-lock with missing packages
- Improved lerna version bump logic

### Bug Fixes

- Fixed TypeError with additional_stacks configuration when using map function
- Fixed cyclic dependencies issue when creating stacks in us-east-1 with additional_stacks config
- Fixed tag_config_data in governed_lakehouse sample configuration
- Added description to installer stack template
- Fixed OpenSearch missing dependency in knowledge base package.json
- Fixed JS files being incorrectly ignored in builds
- Fixed publish pipeline stage issues
- Fixed Macie TypeScript executable reference

### Governance Changes

- Enhanced Lake Formation resource link to assume first region of account from additional stacks
- Improved Lake Formation access control for multi-region deployments

### Data Science/AI/ML Changes

- Added EFS CreateFileSystem permission with encryption enforcement to SageMaker Studio Domain handler for domain creation support
- Added JupyterLab lifecycle configuration support for SageMaker Studio domains
  - JupyterLab apps now support lifecycle configurations similar to Jupyter Server apps
  - Enables custom environment setup and package installation for Studio (Latest) JupyterLab environments
  - Lifecycle configurations can include assets and commands that run when JupyterLab containers launch
- Fixed Data Science config permissions to allow data scientists to open SageMaker AI Studio
- Enhanced SageMaker AI domain with lifecycle configuration setup capabilities
- Improved GAIA Aurora PGVector RAG engine configuration

## [1.2.0] - 2025-10-08

### General Changes

- Enhanced CI/CD pipeline with cornerstone publishing and improved test coverage
- Added Python testing framework integration to CI/CD pipelines
- Improved documentation generation and configuration object documentation
- Enhanced release management with proper versioning and prerelease handling
- Added support for issue and merge request templates
- Improved build processes with better dependency management
- Enhanced error handling and validation across modules
- Added support for testing published NPM packages
- Improved Docker command handling in CI/CD processes

### Security Changes

- Enhanced PCI compliance with additional CDK Nag ruleset validation
- Improved security documentation with consolidated SECURITY.md
- Enhanced AppSec review compliance and findings resolution
- Strengthened KMS encryption actions to remove unnecessary wildcards
- Added Bedrock Guardrail for PII removal capabilities
- Improved least privilege principles for DataZone policies

### Governance Changes

- Enhanced DataZone module with domain units support and improved version handling
- Added Identity Center (IdC) support in Lake Formation settings
- Improved SageMaker Catalog module compatibility with DataZone changes
- Enhanced cross-account lambda invocation samples
- Added Macie session support for account-level deployment
- Improved governance category organization of modules

### Data Lake Changes

- Enhanced multi-region support for MDAA module deployment
- Improved Athena workgroup configurations
- Enhanced S3 bucket lifecycle policy management
- Added support for unique bucket naming with UUID suffixes
- Improved Lake Formation role permissions for bucket write access

### DataOps Changes

- Added support for Scala Glue ETL jobs
- Enhanced DynamoDB app module with new functionality
- Improved DMS module with bug fixes and enhanced endpoint configurations
- Added support for external library references in Glue jobs
- Enhanced DataOps Lambda module with scope override options
- Improved Nifi module with Kubernetes version updates and registry integration
- Added support for custom EventBridge rule inputs
- Enhanced Step Function orchestration blueprints
- Improved Glue workflow timeout handling
- Added continuous log groups for Glue jobs
- Enhanced DataOps project module with improved database and role grant handling

### Data Science/AI/ML Changes

- Enhanced Bedrock Builder module with improved Knowledge Bases and Guardrails support
- Added OpenSearch Serverless Vector DB support
- Enhanced Aurora Serverless Vector DB with sizing parameters
- Improved model invocation logging configuration
- Added support for inference profile endpoint IDs
- Enhanced Bedrock region configuration and resource dependencies
- Improved GenAI Accelerator (GAIA) with v2 enhancements
- Added support for Bedrock Agent deployment independence
- Enhanced knowledge base resyncing functionality based on S3 sources
- Improved SageMaker Studio experience with new default settings
- Added support for custom parsing strategies and chunking configuration

### Data Analytics Changes

- Enhanced Redshift Data Warehouse with support for actual AWS node types
- Added support for Redshift cluster creation from existing snapshots
- Improved QuickSight IP address restrictions
- Enhanced OpenSearch domain configurations

### Core/Utility Changes

- Enhanced EC2 module with improved security group configurations
- Improved SFTP Transfer Family server and user management
- Enhanced EventBridge module with better event bus policy handling
- Added DataSync improvements for data movement services
- Enhanced Lambda layer builds with specific Python runtime support
- Improved CDK asset builds with Docker fallback to pip

## [1.1.0] - 2025-08-15

### General Changes

- Bumped CDK to latest version (2.201.0)
- Bumped CDK Nag to latest version (2.37.1)
- Updated dependencies to resolve security vulnerabilities (aws-cdk-lib, langchain, pydantic, urllib3, opensearch-py, boto3)
- Added multi-region support for MDAA module deployment
- Added deployment hooks functionality
- Enhanced lambda layers to be buildable for specific Python runtimes
- Added snapshot testing for packages and installer
- Improved ESLint configuration and code quality
- Added account-level module duplication checks
- Fixed various build issues and improved error handling
- Updated solution manifest and installer stack template
- Added python unit test framework
- Added validation of service names to ensure conformance with regex requirements

### Security Changes

- Fixed KMS ENCRYPT_ACTIONS to remove unnecessary wildcards
- Ensured DataZone policies follow least privilege principles
- Added Bedrock Guardrail for PII removal

### Governance Changes

- Enhanced DataZone module with domain units support and version regression fixes
- Improved SageMaker Catalog module compatibility with DataZone changes
- Added support for cross-account lambda invocation samples
- Added verbatim feature to role names

### Data Science/AI/ML Changes

- Added GenAI Accelerator v2 as a sample package
- Added Health Data Accelerator (HDA) as a sample package
- Enhanced Bedrock Builder module with Knowledge Bases and Guardrails support
- Added functionality for resyncing knowledge bases based on S3 sources
- Extended DataSource parsing strategies and chunking configuration
- Added Aurora Serverless Vector DB sizing parameters
- Fixed Bedrock region configuration and resource dependencies

### DataOps Changes

- Added support for Scala Glue ETL jobs
- Added continuous log groups for Glue jobs
- Added new DynamoDB app module
- Fixed DMS module bugs and improved module ordering
- Added option to override scope within DataOps Lambda L3 construct
- Improved Iceberg-compliant catalog database names handling
- Fixed role reference cascading updates to dependent resources
- Allow user to request creation of necessary service roles for DMS

## [1.0.0] - 2025-04-24

### General Changes

- Initial General Availability (GA) release

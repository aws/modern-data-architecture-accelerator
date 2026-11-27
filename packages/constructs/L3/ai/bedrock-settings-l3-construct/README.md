# Construct Overview

The Bedrock Settings CDK L3 construct is used to configure and deploy Amazon Bedrock model invocation logging settings to S3 and/or CloudWatch, and optionally to enforce a guardrail on every model invocation in the account and Region.

---

## Deployed Resources

- **Bedrock Model Invocation Logging Configuration**: Configures Amazon Bedrock to log model invocations to specified destinations
- **S3 Bucket**: Encrypted S3 bucket for storing Bedrock model invocation audit logs and the CloudWatch large-data overflow
- **CloudWatch Log Group**: (Optional) Encrypted CloudWatch Log Group for storing Bedrock model invocation audit logs, with PII masking
- **KMS Key**: Encrypts Bedrock logging resources (S3 bucket and CloudWatch logs)
- **IAM Service Role**: Allows Bedrock service to write logs to CloudWatch and S3
- **Custom Resource**: Lambda-based custom resource that configures Bedrock logging settings via API calls
- **Token Usage Alarms**: (Optional) CloudWatch alarms on Bedrock `InputTokenCount` and `OutputTokenCount`, per model (summed across the model IDs listed) and/or account-wide
- **SNS Topic**: (Optional) Alarm notification topic encrypted with the module KMS key, with email subscriptions, a topic policy and key grant letting this module's token alarms publish, and SSM parameters for its name and ARN
- **Enforced Guardrail Configuration**: (Optional) `AWS::Bedrock::EnforcedGuardrailConfiguration` applying a numbered guardrail version to every model invocation in the account and Region

## Configuration Options

- **enableAuditLoggingToS3**: Enable logging of model invocation audit logs to the S3 bucket
- **enableAuditLoggingToCloudwatch**: Enable CloudWatch Log Group creation and logging for model invocation audit logs
- **logDataProtection**: (Optional) Additional data identifiers to mask in the CloudWatch log group, on top of the built-in set. Requires `enableAuditLoggingToCloudwatch`.
- **logRetentionDays**: (Optional) CloudWatch Logs retention in days; omit or `9999` to never expire. Requires `enableAuditLoggingToCloudwatch`.
- **s3RetentionDays**: (Optional) Days to keep log objects in the S3 bucket (current and noncurrent versions); omit to never expire.
- **readRoleRefs**: (Optional) Roles allowed to read the invocation logs in the S3 bucket. Every other principal is denied `s3:GetObject*` on the bucket's objects; with none listed, no principal can read them.

At least one of `enableAuditLoggingToS3` and `enableAuditLoggingToCloudwatch` must be enabled.

Bedrock has one invocation logging configuration per account and Region. Deploying the construct overwrites any existing configuration, and deleting the stack switches invocation logging off for every caller in the account and Region.

- **enforcedGuardrail**: (Optional) A guardrail enforced on every model invocation in the account and Region: `guardrailArn` (unversioned) and `version` (a number; `DRAFT` fails synth), with optional `selectiveContentGuarding` (`system` and `messages`, each `COMPREHENSIVE` by default) and `excludedModels` (foundation model IDs exempt for every caller). It adds to per-request guardrails rather than replacing them. See [Enforced guardrail](../../../../apps/ai/bedrock-settings-app/README.md#enforced-guardrail) for the account-wide effect, deploy order, teardown and the knowledge base parsing interaction.
- **tokenUsageAlarms**: (Optional) Alarms on model token use in the account: `models` (per model, up to 10 model IDs each) and/or `accountTotal`, each with `inputTokenThreshold` and/or `outputTokenThreshold`; a notification target (`notificationTopicArn`, or `createNotificationTopic` with `notificationEmails`); and `periodSeconds` (a multiple of 60), `evaluationPeriods`, and `datapointsToAlarm`. Token metrics count every caller in the account and Region.

## Logging Capabilities

The construct enables comprehensive logging of Bedrock model invocations including:

- Text data delivery
- Image data delivery
- Embedding data delivery
- Video data delivery

## S3 Configuration

The bucket is always created, because it also receives the CloudWatch large-data overflow. When S3 logging is enabled:

- Logs stored with prefix: `bedrock-model-invocation-logs/bedrock-model-invocation`
- Bucket policy allows Bedrock service to write objects
- Objects expire after `s3RetentionDays`, if set; noncurrent versions then expire 1 day after becoming noncurrent

Whichever destinations are enabled, the bucket policy denies `s3:GetObject*` on the bucket's objects to every principal except `readRoleRefs`, which are granted `s3:GetObject*` and `kms:Decrypt` through S3. Cross-account read roles also get `s3:ListBucket`, `s3:GetBucketLocation`, and `kms:DescribeKey` through S3. Objects are stored unmasked, so a read role reads prompts in clear text. See [Who Can Read Invocation Logs in S3](../../../../apps/ai/bedrock-settings-app/README.md#who-can-read-invocation-logs-in-s3) for what readers need in their own IAM, AWS services that read through a role, and who can remove the restriction.

## CloudWatch Configuration

When CloudWatch logging is enabled:

- Creates encrypted CloudWatch Log Group under `/aws/bedrock/model-invocation-logs/`
- Always applies a data protection policy masking a built-in set of PII identifiers on ingestion
- Retention set by `logRetentionDays` (never expires by default)
- Large data delivery fallback to S3 for oversized log entries
- Service role with permissions to write to CloudWatch Logs

## Security Features

- All resources encrypted with customer-managed KMS key
- Least privilege IAM policies with resource-specific permissions
- Service principals restricted to specific account and region
- CloudWatch's publish grant on a module-created alarm topic, and its use of the KMS key, are limited to this module's token alarms
- Bucket policies with condition-based access controls
- Reads of the stored invocation logs denied to every principal except the configured read roles
- An enforced guardrail evaluates all of a request's content by default, whatever guardrail input tags the caller sets

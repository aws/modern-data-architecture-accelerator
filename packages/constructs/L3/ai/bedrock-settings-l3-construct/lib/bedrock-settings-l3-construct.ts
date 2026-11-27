/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  AnyPrincipal,
  ArnPrincipal,
  Effect,
  ManagedPolicy,
  PolicyDocument,
  PolicyStatement,
  ServicePrincipal,
} from 'aws-cdk-lib/aws-iam';
import { Duration } from 'aws-cdk-lib';
import { Code, Runtime } from 'aws-cdk-lib/aws-lambda';
import { RetentionDays } from 'aws-cdk-lib/aws-logs';
import { LifecycleRule } from 'aws-cdk-lib/aws-s3';
import { Construct } from 'constructs';

import { DataProtectionProperty, MdaaLogGroup, validateLogRetentionDays } from '@aws-mdaa/cloudwatch-constructs';
import { MdaaCustomResource, MdaaCustomResourceProps } from '@aws-mdaa/custom-constructs';
import { MdaaRole } from '@aws-mdaa/iam-constructs';
import { MdaaRoleRef } from '@aws-mdaa/iam-role-helper';
import { DECRYPT_ACTIONS, MdaaKmsKey } from '@aws-mdaa/kms-constructs';
import { MdaaL3Construct, MdaaL3ConstructProps } from '@aws-mdaa/l3-construct';
import { MdaaBucket } from '@aws-mdaa/s3-constructs';
import {
  createEnforcedGuardrailConfiguration,
  EnforcedGuardrailProps,
  validateEnforcedGuardrail,
} from './enforced-guardrail';
import { createTokenUsageAlarms, TokenUsageAlarmsProps } from './token-usage-alarms';

// Lambda configuration constants for the custom resource
const LAMBDA_RUNTIME = Runtime.PYTHON_3_14;
const LAMBDA_HANDLER = 'bedrock_settings.lambda_handler';
const LAMBDA_SRC_DIR = '../src/python/bedrock-settings';

// Re-exported so the app config can use the shared types without depending on cloudwatch-constructs.
export { DataProtectionProperty, LogRetentionDays } from '@aws-mdaa/cloudwatch-constructs';

// Key usage granted to the services and the service role which write the logs
const KMS_LOGGING_ACTIONS = ['kms:Encrypt', 'kms:Decrypt', 'kms:ReEncrypt', 'kms:GenerateDataKey', 'kms:DescribeKey'];

// Object reads on the logging bucket, which hold prompts and completions in clear text
const OBJECT_READ_ACTIONS = ['s3:GetObject*'];

// What a cross-account read role needs on the bucket itself to find the objects
const CROSS_ACCOUNT_BUCKET_ACTIONS = ['s3:ListBucket', 's3:GetBucketLocation'];

/**
 * The read roles, split by how a resource policy can match them. A same-account role is matched
 * by role ID through aws:userId. A cross-account role's ID cannot be resolved from this account,
 * so it is matched by ARN.
 */
interface ReadRolePrincipals {
  readonly roleIds: string[];
  readonly crossAccountArns: string[];
}

/**
 * Configuration properties for the Bedrock Settings L3 Construct
 */
export interface BedrockSettingsL3ConstructProps extends MdaaL3ConstructProps {
  /**
   * Enables the S3 destination for model invocation audit logs, in the module's encrypted bucket.
   * The bucket is created either way, because it also receives the CloudWatch large-data overflow.
   *
   * Use cases: Regulatory compliance auditing, long-term log retention, security monitoring, governance
   *
   * AWS: Amazon Bedrock ModelInvocationLogging with S3 destination
   *
   * Validation: Required; Boolean
   **/
  readonly enableAuditLoggingToS3: boolean;
  /**
   * Enables CloudWatch Log Group creation for model invocation audit logs.
   * Creates an encrypted CloudWatch Log Group with PII masking for real-time monitoring and alerting.
   *
   * Use cases: Real-time AI usage monitoring, automated alerting, performance tracking, cost analysis
   *
   * AWS: Amazon Bedrock ModelInvocationLogging with CloudWatch Logs destination
   *
   * Validation: Required; Boolean
   **/
  readonly enableAuditLoggingToCloudwatch: boolean;
  /**
   * Alarms on Amazon Bedrock model token use in this account and Region, per model and/or
   * in total. Token metrics count every caller in the account, not only MDAA-deployed
   * workloads, and a per-model alarm counts only the model IDs it lists.
   *
   * Use cases: token-spend spike alerting, runaway-agent detection, usage-pattern deviation alarms
   *
   * AWS: CloudWatch alarms on AWS/Bedrock InputTokenCount / OutputTokenCount + SNS notification
   *
   * Validation: Optional; TokenUsageAlarmsProps; requires a notification target and at least one threshold
   **/
  readonly tokenUsageAlarms?: TokenUsageAlarmsProps;
  /**
   * CloudWatch Logs data protection for the invocation log group. A built-in set of PII identifiers
   * is always masked; this only adds identifiers. Requires enableAuditLoggingToCloudwatch.
   *
   * Use cases: extending PII masking of prompts and completions with additional identifiers
   *
   * AWS: CloudWatch Logs Data Protection Policy
   *
   * Validation: Optional; DataProtectionProperty; additive only
   **/
  readonly logDataProtection?: DataProtectionProperty;
  /**
   * Retention period for the invocation log group, in days. `9999` or omission means never-expire.
   * Requires enableAuditLoggingToCloudwatch.
   *
   * Use cases: limiting how long prompts are kept, cost management, compliance retention requirements
   *
   * AWS: CloudWatch Logs log group retention
   *
   * Validation: Optional; Number; must be a valid RetentionDays value
   * @default 9999
   **/
  readonly logRetentionDays?: number;
  /**
   * Number of days to keep invocation log objects in the S3 bucket, including the CloudWatch
   * large-data overflow. Noncurrent object versions expire 1 day after becoming noncurrent.
   * Omission means never-expire.
   *
   * Use cases: limiting how long prompts are kept, cost management, compliance retention requirements
   *
   * AWS: S3 lifecycle expiration
   *
   * Validation: Optional; Number; positive integer
   **/
  readonly s3RetentionDays?: number;
  /**
   * Roles allowed to read the invocation logs in the module's S3 bucket. Every other principal,
   * account administrators included, is denied s3:GetObject* on the bucket's objects, although a
   * principal allowed s3:PutBucketPolicy or s3:DeleteBucketPolicy can remove the Deny. The bucket holds
   * the S3 destination and the CloudWatch destination's large-data overflow (binary data and bodies over
   * 100 KB), so the restriction applies when only CloudWatch logging is enabled too. Objects are stored
   * unmasked, so a listed role reads prompts and completions in clear text.
   *
   * Use cases: Incident-responder access to full prompts; Audit of stored conversations; Cross-account log analysis
   *
   * AWS: S3 bucket policy Deny on s3:GetObject*. Listed roles get s3:GetObject* and kms:Decrypt through S3;
   * cross-account roles also get s3:ListBucket, s3:GetBucketLocation and kms:DescribeKey through S3
   *
   * Validation: Optional; array of MdaaRoleRef; supports id, arn, and name references
   * @default - no principal can read the bucket's objects
   **/
  readonly readRoleRefs?: MdaaRoleRef[];
  /**
   * A numbered Bedrock Guardrail version applied to every model invocation in this account and Region,
   * including calls that name no guardrail. It adds to any guardrails a request names, and the most
   * restrictive control wins. It applies to every Bedrock caller in the account and Region, not only to
   * MDAA-deployed workloads, so a misconfigured guardrail affects all of them.
   *
   * Use cases: A baseline guardrail no Bedrock caller in the account can leave out; Organization-wide
   * content policy applied below per-application guardrails
   *
   * AWS: AWS::Bedrock::EnforcedGuardrailConfiguration
   *
   * Validation: Optional; EnforcedGuardrailProps; version must be a number, not DRAFT
   * @default - no guardrail is enforced on the account
   **/
  readonly enforcedGuardrail?: EnforcedGuardrailProps;
}

/**
 * Bedrock Settings L3 Construct
 * This construct configures Amazon Bedrock model invocation logging to capture audit trails
 * of all model interactions. It supports logging to S3 buckets for long-term storage and/or
 * CloudWatch Log Groups for real-time monitoring and analysis.
 * Features:
 * - Creates encrypted storage resources (S3 bucket and/or CloudWatch Log Group)
 * - Configures appropriate IAM roles and policies for Bedrock service access
 * - Implements security best practices with KMS encryption
 * - Always masks PII in the CloudWatch invocation log group with a data protection policy
 * - Applies optional CloudWatch and S3 retention (never-expire by default)
 * - Denies reads of the logging bucket's objects to every principal except the configured read roles
 * - Optionally enforces a numbered guardrail version on every model invocation in the account and Region
 * - Uses custom resource to configure Bedrock logging settings * new BedrockSettingsL3Construct(this, 'BedrockSettings', {
 *   enableAuditLoggingToS3: true,
 *   enableAuditLoggingToCloudwatch: true,
 *   naming: namingConvention
 * });
 */
export class BedrockSettingsL3Construct extends MdaaL3Construct {
  protected readonly props: BedrockSettingsL3ConstructProps;
  private readonly readRoles: ReadRolePrincipals;

  /**
   * Creates a new Bedrock Settings L3 Construct
   * @param scope - The parent construct
   * @param id - The construct identifier
   * @param props - Configuration properties
   */
  constructor(scope: Construct, id: string, props: BedrockSettingsL3ConstructProps) {
    super(scope, id, props);
    this.props = props;

    // Validate configuration before proceeding
    this.validateProps();

    this.readRoles = this.resolveReadRoles();

    // Create storage resources (KMS key, S3 bucket, CloudWatch Log Group)
    const { encryptionKey, loggingBucket, logGroup } = this.createStorageResources();

    // Create IAM resources for Bedrock service access
    const { serviceRole } = this.createIamResources(encryptionKey, logGroup);

    // Configure Bedrock logging settings via custom resource
    this.createBedrockSettingsCustomResource(loggingBucket, logGroup, serviceRole);

    if (this.props.tokenUsageAlarms) {
      createTokenUsageAlarms(this, {
        naming: this.props.naming,
        alarms: this.props.tokenUsageAlarms,
        masterKey: encryptionKey,
      });
    }

    if (this.props.enforcedGuardrail) {
      createEnforcedGuardrailConfiguration(this, this.props.enforcedGuardrail);
    }
  }

  /**
   * Validates the construct properties
   * @throws Error if both logging options are disabled, a CloudWatch-only setting is used without
   *   CloudWatch logging, a retention value is invalid, or the enforced guardrail is malformed
   */
  private validateProps(): void {
    if (this.props.enforcedGuardrail) {
      validateEnforcedGuardrail(this.props.enforcedGuardrail);
    }
    if (!this.props.enableAuditLoggingToCloudwatch && !this.props.enableAuditLoggingToS3) {
      throw new Error('At least one of enableAuditLoggingToCloudwatch or enableAuditLoggingToS3 must be true.');
    }
    if (!this.props.enableAuditLoggingToCloudwatch) {
      const cloudwatchOnlySettings = {
        logRetentionDays: this.props.logRetentionDays,
        logDataProtection: this.props.logDataProtection,
      };
      for (const [field, value] of Object.entries(cloudwatchOnlySettings)) {
        if (value !== undefined) {
          throw new Error(
            `${field} configures the CloudWatch invocation log group and requires enableAuditLoggingToCloudwatch: true.`,
          );
        }
      }
    }
    validateLogRetentionDays(this.props.logRetentionDays, 'logRetentionDays');
    const s3RetentionDays = this.props.s3RetentionDays;
    if (s3RetentionDays !== undefined && (!Number.isInteger(s3RetentionDays) || s3RetentionDays < 1)) {
      throw new Error(`Invalid s3RetentionDays '${s3RetentionDays}'. Must be a positive integer number of days.`);
    }
  }

  /**
   * Resolves the read role references into the IDs and ARNs the bucket and key policies match
   * @returns Same-account role IDs and cross-account role ARNs
   */
  private resolveReadRoles(): ReadRolePrincipals {
    const roles = this.props.roleHelper.resolveRoleRefsWithOrdinals(this.props.readRoleRefs ?? [], 'Read');
    // A role listed twice would otherwise repeat its principal and condition values
    return {
      roleIds: [...new Set(roles.filter(role => !role.isCrossAccount()).map(role => role.id()))],
      crossAccountArns: [...new Set(roles.filter(role => role.isCrossAccount()).map(role => role.arn()))],
    };
  }

  /**
   * Builds the aws:userId condition values which match any session of the same-account read roles
   * @returns The condition key and one pattern per same-account read role
   */
  private readRoleUserIds(): { [key: string]: string[] } {
    return { 'aws:userId': this.readRoles.roleIds.map(roleId => `${roleId}:*`) };
  }

  /**
   * Creates an Allow for the same-account read roles. It names any principal, so the aws:userId
   * condition which limits it to the read roles' sessions is always added here, with the principal.
   * @param props - Statement Sid, actions, resources, and any conditions to add to the aws:userId one
   * @returns The Allow statement for the same-account read roles
   */
  private sameAccountReadRoleStatement(props: {
    sid?: string;
    actions: string[];
    resources: string[];
    conditions?: { [operator: string]: { [key: string]: string } };
  }): PolicyStatement {
    return new PolicyStatement({
      sid: props.sid,
      effect: Effect.ALLOW,
      principals: [new AnyPrincipal()], //NOSONAR - the aws:userId condition below limits this to the read roles
      actions: props.actions,
      resources: props.resources,
      conditions: { StringLike: this.readRoleUserIds(), ...props.conditions },
    });
  }

  /**
   * Builds the condition which limits a key grant to decryption by S3, the only reader the
   * read roles need. The same key also encrypts the log group and the alarm topic.
   * KMS ViaService names end in .amazonaws.com in every partition, so the stack's URL suffix
   * (amazonaws.com.cn in aws-cn) must not be used here.
   * @returns The kms:ViaService condition values
   */
  private viaS3(): { [key: string]: string } {
    return { 'kms:ViaService': `s3.${this.region}.amazonaws.com` };
  }

  /**
   * Creates all storage resources needed for Bedrock logging
   * @returns Object containing the created encryption key, logging bucket, and log group
   */
  private createStorageResources() {
    // Create KMS key for encrypting all logging resources
    const encryptionKey = this.createEncryptionKey();

    // Create CloudWatch Log Group if enabled
    const logGroup = this.createLogGroup(encryptionKey);

    // Create S3 bucket for log storage
    const loggingBucket = this.createLoggingBucket(encryptionKey);

    return { encryptionKey, loggingBucket, logGroup };
  }

  /**
   * Creates a KMS key for encrypting Bedrock logging resources
   * @returns The created KMS key with appropriate policies for Bedrock, CloudWatch, and S3 access
   */
  private createEncryptionKey(): MdaaKmsKey {
    const keyPolicy = this.createKmsKeyPolicy();

    return new MdaaKmsKey(this, 'bedrock-kms-key', {
      alias: 'bedrock-kms-key',
      description: 'KMS key for bedrock invocation logs',
      naming: this.props.naming,
      policy: keyPolicy,
    });
  }

  /**
   * Creates the KMS key policy allowing access from Bedrock, CloudWatch Logs, and S3
   * @returns PolicyDocument with statements for all required services
   */
  private createKmsKeyPolicy(): PolicyDocument {
    return new PolicyDocument({
      statements: [
        // Allow account root full access to the key
        new PolicyStatement({
          effect: Effect.ALLOW,
          principals: [new ArnPrincipal(`arn:aws:iam::${this.account}:root`)],
          actions: ['kms:*'],
          resources: ['*'],
        }),
        // Allow Bedrock service to generate data keys for encryption
        new PolicyStatement({
          effect: Effect.ALLOW,
          principals: [new ServicePrincipal('bedrock.amazonaws.com')],
          actions: ['kms:GenerateDataKey'],
          resources: ['*'],
          conditions: {
            ArnLike: { 'aws:SourceArn': `arn:aws:bedrock:${this.region}:${this.account}:*` },
            StringEquals: { 'aws:SourceAccount': this.account },
          },
        }),
        // Allow CloudWatch Logs service to encrypt/decrypt log data
        new PolicyStatement({
          effect: Effect.ALLOW,
          principals: [new ServicePrincipal('logs.amazonaws.com')],
          actions: KMS_LOGGING_ACTIONS,
          resources: ['*'],
          conditions: {
            ArnLike: {
              'kms:EncryptionContext:aws:logs:arn': `arn:aws:logs:${this.region}:${this.account}:log-group:*`,
            },
          },
        }),
        // Allow S3 logging service to encrypt/decrypt log objects
        new PolicyStatement({
          effect: Effect.ALLOW,
          principals: [new ServicePrincipal('logging.s3.amazonaws.com')],
          actions: KMS_LOGGING_ACTIONS,
          resources: ['*'],
          conditions: {
            ArnLike: {
              'kms:EncryptionContext:aws:s3:arn': `arn:aws:s3:::*bedrock-logs-${this.account}-${this.region}`,
            },
          },
        }),
        ...this.createReadRoleKeyStatements(),
      ],
    });
  }

  /**
   * Creates the key policy statements which let the read roles decrypt the logging bucket's objects
   * @returns Decrypt-only grants for the same-account and cross-account read roles
   */
  private createReadRoleKeyStatements(): PolicyStatement[] {
    const sameAccountStatements =
      this.readRoles.roleIds.length > 0
        ? [
            this.sameAccountReadRoleStatement({
              actions: DECRYPT_ACTIONS,
              resources: ['*'],
              conditions: { StringEquals: this.viaS3() },
            }),
          ]
        : [];
    // Cross-account key users also get DescribeKey, as in MdaaKmsKey, limited to S3 like Decrypt
    const crossAccountStatements =
      this.readRoles.crossAccountArns.length > 0
        ? [
            new PolicyStatement({
              effect: Effect.ALLOW,
              principals: this.readRoles.crossAccountArns.map(arn => new ArnPrincipal(arn)),
              actions: [...DECRYPT_ACTIONS, 'kms:DescribeKey'],
              resources: ['*'],
              conditions: { StringEquals: this.viaS3() },
            }),
          ]
        : [];
    return [...sameAccountStatements, ...crossAccountStatements];
  }

  /**
   * Creates a CloudWatch Log Group for Bedrock model invocation logs if enabled
   * @param encryptionKey - KMS key for encrypting log data
   * @returns The created log group or undefined if CloudWatch logging is disabled
   */
  private createLogGroup(encryptionKey: MdaaKmsKey): MdaaLogGroup | undefined {
    if (!this.props.enableAuditLoggingToCloudwatch) {
      return undefined;
    }

    return new MdaaLogGroup(this, 'bedrock-invocation-logs', {
      logGroupName: 'bedrock-model-invocation',
      retention: this.props.logRetentionDays ?? RetentionDays.INFINITE,
      encryptionKey,
      logGroupNamePathPrefix: '/aws/bedrock/model-invocation-logs',
      naming: this.props.naming,
      dataProtection: { ...this.props.logDataProtection, policyName: 'bedrock-invocation-data-protection' },
    });
  }

  /**
   * Creates an S3 bucket for storing Bedrock model invocation logs
   * @param encryptionKey - KMS key for encrypting bucket contents
   * @returns The created S3 bucket with appropriate policies and suppressions
   */
  private createLoggingBucket(encryptionKey: MdaaKmsKey): MdaaBucket {
    const loggingBucket = new MdaaBucket(this, 'bedrock-invocation-logs-s3', {
      bucketName: 'logs-model-invocation',
      encryptionKey,
      naming: this.props.naming,
      lifecycleRules: this.createLifecycleRules(),
    });

    // Add bucket policy to allow Bedrock service access
    this.addBucketPolicy(loggingBucket);

    // Restrict who can read the logs. Applied whatever the destinations, because the bucket
    // always receives the CloudWatch destination's large-data overflow.
    loggingBucket.addToResourcePolicy(this.createReadDenyStatement(loggingBucket));
    this.createReadAllowStatements(loggingBucket).forEach(statement => loggingBucket.addToResourcePolicy(statement));

    return loggingBucket;
  }

  /**
   * Creates the bucket-wide expiration rule for s3RetentionDays. The bucket holds only invocation
   * logs (the S3 destination and the CloudWatch large-data overflow), so no prefix is needed.
   * @returns The lifecycle rules, or undefined to keep objects indefinitely
   */
  private createLifecycleRules(): LifecycleRule[] | undefined {
    if (this.props.s3RetentionDays === undefined) {
      return undefined;
    }
    return [
      {
        id: 'expire-model-invocation-logs',
        expiration: Duration.days(this.props.s3RetentionDays),
        // The bucket is versioned, so expiration only adds a delete marker; the data is removed
        // when the resulting noncurrent version expires.
        noncurrentVersionExpiration: Duration.days(1),
      },
    ];
  }

  /**
   * Creates the statement denying object reads to every principal except the read roles.
   * It denies reads only: Bedrock writes the logs as a service principal and must not be blocked.
   * @param bucket - The logging bucket
   * @returns The Deny statement, unconditional when no read roles are configured
   */
  private createReadDenyStatement(bucket: MdaaBucket): PolicyStatement {
    // Keys within one condition operator are ANDed, so the Deny applies only to a principal
    // which matches neither list. A key with no values would match nothing, so it is omitted.
    const excludedPrincipals = {
      ...(this.readRoles.roleIds.length > 0 ? this.readRoleUserIds() : {}),
      ...(this.readRoles.crossAccountArns.length > 0 ? { 'aws:PrincipalArn': this.readRoles.crossAccountArns } : {}),
    };
    return new PolicyStatement({
      sid: 'DenyObjectReadsExceptReadRoles',
      effect: Effect.DENY,
      principals: [new AnyPrincipal()],
      actions: OBJECT_READ_ACTIONS,
      resources: [bucket.arnForObjects('*')],
      conditions: Object.keys(excludedPrincipals).length > 0 ? { StringNotLike: excludedPrincipals } : undefined,
    });
  }

  /**
   * Creates the statements granting the read roles access to the logging bucket's objects
   * @param bucket - The logging bucket
   * @returns Allow statements for the same-account and cross-account read roles
   */
  private createReadAllowStatements(bucket: MdaaBucket): PolicyStatement[] {
    const sameAccountStatements =
      this.readRoles.roleIds.length > 0
        ? [
            this.sameAccountReadRoleStatement({
              sid: 'AllowObjectReadsToReadRoles',
              actions: OBJECT_READ_ACTIONS,
              resources: [bucket.arnForObjects('*')],
            }),
          ]
        : [];
    // A principal in another account gets nothing on this bucket from its own IAM alone, so it
    // also needs the bucket-level grants to list and locate the bucket.
    const crossAccountStatements =
      this.readRoles.crossAccountArns.length > 0
        ? [
            new PolicyStatement({
              sid: 'AllowReadsToCrossAccountReadRoles',
              effect: Effect.ALLOW,
              principals: this.readRoles.crossAccountArns.map(arn => new ArnPrincipal(arn)),
              actions: [...OBJECT_READ_ACTIONS, ...CROSS_ACCOUNT_BUCKET_ACTIONS],
              resources: [bucket.bucketArn, bucket.arnForObjects('*')],
            }),
          ]
        : [];
    return [...sameAccountStatements, ...crossAccountStatements];
  }

  /**
   * Adds a bucket policy allowing Bedrock service to write log objects
   * @param bucket - The S3 bucket to add the policy to
   */
  private addBucketPolicy(bucket: MdaaBucket): void {
    bucket.addToResourcePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['s3:PutObject'],
        principals: [new ServicePrincipal('bedrock.amazonaws.com')],
        resources: [bucket.arnForObjects('*')],
        conditions: {
          StringEquals: { 'aws:SourceAccount': this.account },
          ArnLike: { 'aws:SourceArn': `arn:aws:bedrock:${this.region}:${this.account}:*` },
        },
      }),
    );
  }

  /**
   * Creates IAM resources required for Bedrock logging service
   * @param encryptionKey - KMS key for encryption permissions
   * @param logGroup - CloudWatch Log Group for logging permissions (optional)
   * @returns Object containing the created service role
   */
  private createIamResources(encryptionKey: MdaaKmsKey, logGroup: MdaaLogGroup | undefined) {
    const serviceRolePolicy = this.createServiceRolePolicy(encryptionKey, logGroup);
    const serviceRole = this.createServiceRole(serviceRolePolicy);

    return { serviceRole };
  }

  /**
   * Creates a managed policy for the Bedrock logging service role
   * @param encryptionKey - KMS key for encryption permissions
   * @param logGroup - CloudWatch Log Group for logging permissions (optional)
   * @returns The created managed policy with appropriate permissions
   */
  private createServiceRolePolicy(encryptionKey: MdaaKmsKey, logGroup: MdaaLogGroup | undefined): ManagedPolicy {
    const statements = [
      // Allow KMS operations for encrypting/decrypting log data
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: KMS_LOGGING_ACTIONS,
        resources: [encryptionKey.keyArn],
      }),
    ];

    // Add CloudWatch Logs permissions if log group is enabled
    if (logGroup) {
      statements.push(
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
          resources: [logGroup.logGroupArn],
        }),
      );
    }

    return new ManagedPolicy(this, 'bedrock-logging-service-role-policy', {
      description: 'Bedrock logging service role policy',
      statements,
    });
  }

  /**
   * Creates the IAM service role for Bedrock logging
   * @param serviceRolePolicy - The managed policy to attach to the role
   * @returns The created service role that Bedrock can assume for logging operations
   */
  private createServiceRole(serviceRolePolicy: ManagedPolicy): MdaaRole {
    return new MdaaRole(this, 'bedrock-logging-service-role', {
      description: 'Bedrock logging service role',
      roleName: 'bedrock-logging-service-role',
      naming: this.props.naming,
      assumedBy: new ServicePrincipal('bedrock.amazonaws.com'),
      createParams: false,
      createOutputs: false,
      managedPolicies: [serviceRolePolicy],
    });
  }

  /**
   * Creates a custom resource to configure Bedrock model invocation logging settings
   * @param loggingBucket - S3 bucket for log storage
   * @param logGroup - CloudWatch Log Group for real-time logs (optional)
   * @param serviceRole - IAM role for Bedrock logging service
   * @returns The created custom resource that manages Bedrock logging configuration
   */
  private createBedrockSettingsCustomResource(
    loggingBucket: MdaaBucket,
    logGroup: MdaaLogGroup | undefined,
    serviceRole: MdaaRole,
  ): MdaaCustomResource {
    const crProps: MdaaCustomResourceProps = {
      resourceType: 'logs-model-invocation',
      code: Code.fromAsset(`${__dirname}/${LAMBDA_SRC_DIR}`),
      runtime: LAMBDA_RUNTIME,
      handler: LAMBDA_HANDLER,
      handlerRolePolicyStatements: [
        // Allow Lambda to manage Bedrock logging configuration
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions: [
            'bedrock:DeleteModelInvocationLoggingConfiguration',
            'bedrock:GetModelInvocationLoggingConfiguration',
            'bedrock:PutModelInvocationLoggingConfiguration',
          ],
          resources: ['*'],
        }),
        // Allow Lambda to pass the service role to Bedrock
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions: ['iam:PassRole'],
          resources: [serviceRole.roleArn],
        }),
      ],
      handlerPolicySuppressions: [
        {
          id: 'AwsSolutions-IAM5',
          reason:
            'Bedrock logging configuration APIs (DeleteModelInvocationLoggingConfiguration, ' +
            'GetModelInvocationLoggingConfiguration, PutModelInvocationLoggingConfiguration) ' +
            'do not support resource-level permissions and require wildcard resources.',
        },
      ],
      // Configuration properties passed to the Lambda function
      handlerProps: {
        enableAuditLoggingToS3: this.props.enableAuditLoggingToS3,
        s3Config: {
          s3Bucket: loggingBucket.bucketName,
          s3Prefix: 'bedrock-model-invocation-logs/bedrock-model-invocation',
        },
        enableAuditLoggingToCloudwatch: this.props.enableAuditLoggingToCloudwatch,
        cloudwatchConfig: {
          cloudwatchLogGroupName: logGroup?.logGroupName,
          cloudwatchLoggingRoleArn: serviceRole.roleArn,
          // S3 fallback for large CloudWatch log entries that exceed size limits
          largeDataDeliveryS3Config: {
            s3Bucket: loggingBucket.bucketName,
            s3Prefix: 'bedrock-model-invocation-logs/bedrock-model-invocation/cloudwatch-logs-large-data-delivery/',
          },
        },
      },
      naming: this.props.naming,
      environment: { LOG_LEVEL: 'INFO' },
    };

    return new MdaaCustomResource(this, 'bedrock-settings-cr', crProps);
  }
}

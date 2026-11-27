/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaAgentcoreMemory, NamedMemoryStrategyProps } from '@aws-mdaa/bedrock-constructs';
import {
  createMdaaVendedLogDelivery,
  DataProtectionProperty,
  validateLogRetentionDays,
} from '@aws-mdaa/cloudwatch-constructs';
import { MdaaManagedPolicy } from '@aws-mdaa/iam-constructs';
import { MdaaResolvableRole, MdaaRoleRef } from '@aws-mdaa/iam-role-helper';
import { MdaaL3Construct, MdaaL3ConstructProps } from '@aws-mdaa/l3-construct';
import { Annotations, RemovalPolicy, Stack } from 'aws-cdk-lib';
import { CfnResourcePolicy } from 'aws-cdk-lib/aws-bedrockagentcore';
import { Effect, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { IKey } from 'aws-cdk-lib/aws-kms';
import { Construct } from 'constructs';
import { createHash } from 'node:crypto';

export { DataProtectionProperty } from '@aws-mdaa/cloudwatch-constructs';
// Re-export the L2 strategy surface so importers of this L3 (and bedrock-builder) get one entry point.
export {
  MdaaAgentcoreMemory,
  MemoryRecordFieldProperty,
  MemoryRecordFieldType,
  MemoryRecordSchemaProperty,
  MemoryStrategyProps,
  MemoryStrategyType,
  NamedMemoryStrategyProps,
  RECORD_EXPIRY_NEVER,
} from '@aws-mdaa/bedrock-constructs';

/** What an `accessRoles` entry may do: write and read events, and read long-term records. */
export const MEMORY_EVENT_ACTIONS: readonly string[] = [
  'bedrock-agentcore:CreateEvent',
  'bedrock-agentcore:GetEvent',
  'bedrock-agentcore:ListEvents',
];
/**
 * The record reads a `namespacePrefix` can confine. `GetMemoryRecord` is left out: a read of one record
 * by its ID does not satisfy the namespace condition, even for a record inside the prefix, so granting it
 * under the condition would grant nothing.
 */
export const MEMORY_NAMESPACE_SCOPED_RECORD_READ_ACTIONS: readonly string[] = [
  'bedrock-agentcore:RetrieveMemoryRecords',
  'bedrock-agentcore:ListMemoryRecords',
];
/** The record reads of an access role without a `namespacePrefix`: the scoped reads plus a read by ID. */
export const MEMORY_RECORD_READ_ACTIONS: readonly string[] = [
  ...MEMORY_NAMESPACE_SCOPED_RECORD_READ_ACTIONS,
  'bedrock-agentcore:GetMemoryRecord',
];
/** What an `erasureRoles` entry may do: find events and records, and delete them. */
export const MEMORY_ERASURE_ACTIONS: readonly string[] = [
  'bedrock-agentcore:ListActors',
  'bedrock-agentcore:ListSessions',
  'bedrock-agentcore:ListEvents',
  'bedrock-agentcore:ListMemoryRecords',
  'bedrock-agentcore:DeleteEvent',
  'bedrock-agentcore:DeleteMemoryRecord',
  'bedrock-agentcore:BatchDeleteMemoryRecords',
];
/**
 * The Memory data-plane actions a memory resource-based policy governs: every action the Service
 * Authorization Reference lists on the memory resource other than the control plane. Control-plane
 * actions (GetMemory, UpdateMemory, DeleteMemory) are excluded so the policy never blocks the
 * deployment.
 */
export const MEMORY_DATA_PLANE_ACTIONS: readonly string[] = [
  'bedrock-agentcore:CreateEvent',
  'bedrock-agentcore:GetEvent',
  'bedrock-agentcore:DeleteEvent',
  'bedrock-agentcore:ListEvents',
  'bedrock-agentcore:ListActors',
  'bedrock-agentcore:ListSessions',
  'bedrock-agentcore:GetMemoryRecord',
  'bedrock-agentcore:ListMemoryRecords',
  'bedrock-agentcore:RetrieveMemoryRecords',
  'bedrock-agentcore:DeleteMemoryRecord',
  'bedrock-agentcore:BatchCreateMemoryRecords',
  'bedrock-agentcore:BatchUpdateMemoryRecords',
  'bedrock-agentcore:BatchDeleteMemoryRecords',
  'bedrock-agentcore:StartMemoryExtractionJob',
  'bedrock-agentcore:ListMemoryExtractionJobs',
  'bedrock-agentcore:IngestData',
];
/** KMS use the Memory data plane makes with the caller's credentials on a CMK-encrypted memory. */
const MEMORY_CALLER_KMS_ACTIONS: readonly string[] = [
  'kms:Decrypt',
  'kms:GenerateDataKey',
  'kms:GenerateDataKeyWithoutPlaintext',
  'kms:DescribeKey',
];

// Whole segments only: a literal, or the value of one principal tag on the calling session.
const NAMESPACE_PREFIX_PATTERN = /^\/(([a-zA-Z0-9_-]+|\$\{aws:PrincipalTag\/[a-zA-Z0-9_.:/=+@-]{1,128}\})\/)*$/;
const PRINCIPAL_TAG_VARIABLE = '${aws:PrincipalTag/';
const PRINCIPAL_TAG_KEY_PATTERN = /^[a-zA-Z0-9_.:/=+@-]{1,128}$/;

/**
 * A role granted data-plane access to the memory: `CreateEvent`, `GetEvent` and `ListEvents`, plus
 * `RetrieveMemoryRecords`, `ListMemoryRecords` and, without a `namespacePrefix`, `GetMemoryRecord`, on
 * this memory's ARN only, and use of the memory's KMS key through AgentCore. No delete actions and no
 * control-plane actions.
 *
 * Use cases: an agent or orchestrator that writes conversations and retrieves extracted records
 *
 * AWS: IAM customer-managed policy attached to the referenced role
 *
 * Validation: a role reference (id, arn or name); the role must be in this account and not SSO-managed
 */
export interface MemoryAccessRoleProperty extends MdaaRoleRef {
  /**
   * Restricts the record reads to namespaces under this prefix, with `StringLike
   * bedrock-agentcore:namespace "<prefix>*"`, and reads by hierarchy path to paths under it, with
   * `StringLike bedrock-agentcore:namespacePath "<prefix>*"`. A read that names neither, or one outside
   * the prefix, is then denied. Event actions carry no namespace key, so they are unaffected. A segment
   * may be `${aws:PrincipalTag/<tag>}`, which IAM replaces with that tag's value on the calling
   * session, so a per-user session reads only its own records, for example
   * `/support/${aws:PrincipalTag/support-user}/`. `GetMemoryRecord` is then not granted: a read of one
   * record by its ID does not satisfy the condition, even inside the prefix, so the role reads records
   * with `ListMemoryRecords` and `RetrieveMemoryRecords`.
   *
   * Use cases: one role per tenant or repository subtree; per-user record reads; a backstop to application-side scoping
   *
   * AWS: IAM condition keys bedrock-agentcore:namespace and bedrock-agentcore:namespacePath
   *
   * Validation: Optional; starts and ends with '/'; segments of letters, digits, '-' and '_', or `${aws:PrincipalTag/<tag>}`
   * @pattern ^/(([a-zA-Z0-9_-]+|\$\{aws:PrincipalTag/[a-zA-Z0-9_.:/=+@-]{1,128}\})/)+$|^/$
   **/
  readonly namespacePrefix?: string;
  /**
   * Binds the event actions to the caller's own actor: `bedrock-agentcore:actorId` must equal the
   * value of this principal tag on the calling session. Meaningful only when principals map to actors,
   * such as a per-user agent session tagged with the user. Record reads carry no actorId key, so
   * also set namespacePrefix with the same `${aws:PrincipalTag/<tag>}` segment, or every session of
   * the role can read every actor's records; synth warns when it is missing.
   *
   * Use cases: aligning the actor key with the authenticated identity (Agentic AI Lens AGENTPERF03-BP01)
   *
   * AWS: IAM condition bedrock-agentcore:actorId == ${aws:PrincipalTag/<tag>}
   *
   * Validation: Optional; an IAM tag key, 1-128 characters
   * @pattern ^[a-zA-Z0-9_.:/=+@-]{1,128}$
   **/
  readonly actorIdFromPrincipalTag?: string;
}

/**
 * Memory log delivery. MDAA provisions a CMK-encrypted CloudWatch Logs vended delivery of the
 * memory's application logs (extraction and consolidation progress, with actor, session and
 * namespace identifiers), with PII masking always on.
 *
 * Use cases: audit and troubleshooting of extraction, retention tuning, opt-out
 *
 * AWS: AWS::Logs::DeliverySource / DeliveryDestination / Delivery + a CWL destination log group
 *
 * Validation: Optional; omit for the default (enabled, indefinite retention)
 */
export interface MemoryLogDeliveryProperty {
  /**
   * Whether to provision the log delivery. Set `false` to opt out - not recommended: the memory's
   * extraction and consolidation activity, which shows what was derived from which actor and session,
   * is then not recorded anywhere. Opt out only where another control captures that activity, or for
   * a memory that holds no personal data.
   *
   * Use cases: opting out of memory log capture where another control records extraction activity
   *
   * AWS: gates creation of the DeliverySource / DeliveryDestination / Delivery + destination log group
   *
   * Validation: Optional; Boolean
   * @default true
   **/
  readonly enabled?: boolean;
  /**
   * Retention (in days) for the destination log group. Accepts any CloudWatch Logs `RetentionDays`
   * value; `9999` means never-expire, which is also the result of omitting the field. Indefinite by
   * default, like the module's Runtime and Gateway log groups, because these logs record what was
   * extracted from which actor and session, which an audit or erasure request may need after the events
   * themselves have expired. Set a finite window where data-minimization rules require one.
   *
   * Use cases: cost control, compliance retention windows
   *
   * AWS: AWS::Logs::LogGroup RetentionInDays
   *
   * Validation: Optional; must be a valid CloudWatch Logs RetentionDays value (9999 for never-expire)
   * @default 9999
   **/
  readonly logRetentionDays?: number;
  /**
   * Additional data identifiers to mask in the memory's logs. A built-in set of PII identifiers is
   * always masked; this can only add to it.
   *
   * Use cases: extending PII masking with organization-specific identifiers
   *
   * AWS: CloudWatch Logs Data Protection Policy
   *
   * Validation: Optional; DataProtectionProperty; additive only
   **/
  readonly dataProtection?: DataProtectionProperty;
}

/**
 * Configuration for a Bedrock AgentCore Memory: short-term events and the long-term strategies that
 * extract records from them. The memory is always encrypted with the caller's customer-managed key
 * and retained on stack deletion.
 *
 * Isolation between actors rests on the `actorId` and `sessionId` the caller passes. The service
 * checks them against no identity, so passing the wrong value reads or writes another actor's
 * memory; deriving them from an authenticated identity is application work.
 *
 * Use cases: agents that remember across sessions, per-user or per-tenant long-term memory
 *
 * AWS: AWS::BedrockAgentCore::Memory
 *
 * Validation: eventExpiryDays is required; see each strategy
 *
 * Name-less base of the memory config surface, so an orchestrating module (bedrock-builder) can key a
 * memory by name, while {@link BedrockAgentcoreMemoryProps} adds `memoryName` and the key back.
 */
export interface MemoryConfigProps {
  /**
   * Description of the memory.
   *
   * Use cases: documentation
   *
   * AWS: AWS::BedrockAgentCore::Memory Description
   *
   * Validation: Optional; String; 1-4096 characters
   **/
  readonly description?: string;
  /**
   * Days short-term events (the raw conversation turns) are kept. There is no default: retention for
   * events and for long-term records are separate, explicit decisions.
   *
   * Use cases: keeping transcripts only until extraction has run, conversation history windows
   *
   * AWS: AWS::BedrockAgentCore::Memory EventExpiryDuration
   *
   * Validation: Required; integer 3-3650
   *
   * @TJS-type integer
   * @minimum 3
   * @maximum 3650
   **/
  readonly eventExpiryDays: number;
  /**
   * Long-term strategies, keyed by strategy name. Each extracts records from events through an
   * Amazon Bedrock model, so conversation content travels through a model on its way into durable
   * storage. Without strategies the memory keeps short-term events only.
   *
   * Use cases: facts, preferences, session summaries, episodes and reflections
   *
   * AWS: AWS::BedrockAgentCore::Memory MemoryStrategies
   *
   * Validation: Optional; NamedMemoryStrategyProps
   **/
  readonly strategies?: NamedMemoryStrategyProps;
  /**
   * Roles granted data-plane access to this memory (see {@link MemoryAccessRoleProperty}).
   *
   * Use cases: the agent runtime or orchestrator that reads and writes the memory
   *
   * AWS: IAM customer-managed policies attached to the referenced roles
   *
   * Validation: Optional; MemoryAccessRoleProperty[]
   **/
  readonly accessRoles?: MemoryAccessRoleProperty[];
  /**
   * Roles granted the deletion path: `DeleteEvent`, `DeleteMemoryRecord` and
   * `BatchDeleteMemoryRecords`, plus the list actions needed to find what to delete (`ListActors`,
   * `ListSessions`, `ListEvents`, `ListMemoryRecords`). Kept apart from accessRoles so that an agent
   * cannot erase memory and an eraser cannot write it.
   *
   * Use cases: erasure requests, quarantining a poisoned record
   *
   * AWS: IAM customer-managed policies attached to the referenced roles
   *
   * Validation: Optional; MdaaRoleRef[]; the roles must be in this account and not SSO-managed
   **/
  readonly erasureRoles?: MdaaRoleRef[];
  /**
   * Attaches a resource-based policy that denies every Memory data-plane action to any principal not
   * listed in accessRoles or erasureRoles, so an identity-policy grant elsewhere in the account cannot
   * widen access to this memory. Control-plane actions are not covered. Off by default because the Deny
   * also cuts off any access granted outside this module, such as a role another team grants with its
   * own identity policy; without it, the module still grants only the listed roles. The policy is
   * retained with the memory.
   *
   * Use cases: making the memory enforce its own access list
   *
   * AWS: AWS::BedrockAgentCore::ResourcePolicy
   *
   * Validation: Optional; Boolean; requires at least one accessRoles or erasureRoles entry
   * @default false
   **/
  readonly restrictToListedRoles?: boolean;
  /**
   * Memory log delivery. Omit for the default: enabled, indefinite retention, PII masking.
   *
   * Use cases: audit logging, retention tuning, opt-out
   *
   * AWS: CloudWatch Logs vended delivery (DeliverySource / DeliveryDestination / Delivery)
   *
   * Validation: Optional; MemoryLogDeliveryProperty
   **/
  readonly logDelivery?: MemoryLogDeliveryProperty;
}

/**
 * Full configuration for a standalone Bedrock AgentCore Memory: the name-less {@link MemoryConfigProps}
 * plus the memory's name and its customer-managed key.
 */
export interface BedrockAgentcoreMemoryProps extends MemoryConfigProps {
  /**
   * Logical memory name. MDAA-named and sanitized to the memory name pattern
   * (`^[a-zA-Z][a-zA-Z0-9_]{0,47}$`). Renaming replaces the memory.
   **/
  readonly memoryName: string;
  /**
   * The customer-managed KMS key for the memory and its logs, provided by the caller. Changing the key
   * replaces the memory. The key policy must already allow CloudWatch Logs and
   * `delivery.logs.amazonaws.com` use for the log delivery, and IAM policies in this account to grant
   * the key (the construct grants the roles it references through identity policies).
   **/
  readonly kmsKey: IKey;
}

/** L3 construct props combining memory config with MDAA infrastructure properties. */
export interface BedrockAgentcoreMemoryL3ConstructProps extends MdaaL3ConstructProps, BedrockAgentcoreMemoryProps {}

/**
 * MDAA L3 construct that deploys a compliant Bedrock AgentCore Memory: the `MdaaAgentcoreMemory` L2
 * (customer-managed key, explicit event and record expiry, retained), least-privilege data-plane
 * grants for the access and erasure roles, an optional resource-based policy that confines access to those roles,
 * and a CMK-encrypted, PII-masked log delivery.
 */
export class BedrockAgentcoreMemoryL3Construct extends MdaaL3Construct {
  public readonly memory: MdaaAgentcoreMemory;
  protected readonly props: BedrockAgentcoreMemoryL3ConstructProps;

  constructor(scope: Construct, id: string, props: BedrockAgentcoreMemoryL3ConstructProps) {
    super(scope, id, props);
    this.props = props;

    // The L2 validates the memory and its strategies when it is built; the access config is this L3's own.
    const strategies = props.strategies ?? {};
    this.validateAccessConfig(props);
    validateLogRetentionDays(props.logDelivery?.logRetentionDays, 'logDelivery.logRetentionDays');

    this.memory = new MdaaAgentcoreMemory(this, 'Memory', {
      naming: props.naming,
      createParams: props.createParams,
      createOutputs: props.createOutputs,
      memoryName: props.memoryName,
      kmsKeyArn: props.kmsKey.keyArn,
      eventExpiryDays: props.eventExpiryDays,
      description: props.description,
      strategies,
    });

    const accessRoles = this.grantAccessRoles(props);
    const erasureRoles = this.grantErasureRoles(props);
    if (props.restrictToListedRoles) {
      this.createResourcePolicy([...accessRoles, ...erasureRoles]);
    }
    this.createLogDelivery(props);
  }

  /**
   * Validates the access configuration before any resource is built.
   *
   * @throws Error on a malformed namespacePrefix or principal tag key, or restrictToListedRoles with no roles
   */
  private validateAccessConfig(props: BedrockAgentcoreMemoryProps): void {
    (props.accessRoles ?? []).forEach((access, index) =>
      this.validateAccessRole(`Memory "${props.memoryName}" accessRoles[${index}]`, access),
    );
    this.validateRoleLists(props);
    if (props.restrictToListedRoles && (props.accessRoles ?? []).length + (props.erasureRoles ?? []).length === 0) {
      throw new Error(
        `Memory "${props.memoryName}" sets restrictToListedRoles but lists no accessRoles or erasureRoles, which would ` +
          'deny every data-plane call.',
      );
    }
  }

  /**
   * Validates one access role's scoping, and warns when an actor-bound role leaves its record reads
   * open to every actor.
   *
   * @throws Error on a malformed namespacePrefix or principal tag key
   */
  private validateAccessRole(context: string, access: MemoryAccessRoleProperty): void {
    if (access.namespacePrefix != null && !NAMESPACE_PREFIX_PATTERN.test(access.namespacePrefix)) {
      throw new Error(
        `${context} namespacePrefix "${access.namespacePrefix}" must start and end with '/', with segments of letters, ` +
          "digits, '-' and '_', or ${aws:PrincipalTag/<tag>}: IAM namespace conditions match the normalized namespace form.",
      );
    }
    if (access.actorIdFromPrincipalTag == null) {
      return;
    }
    if (!PRINCIPAL_TAG_KEY_PATTERN.test(access.actorIdFromPrincipalTag)) {
      throw new Error(
        `${context} actorIdFromPrincipalTag "${access.actorIdFromPrincipalTag}" is not a valid IAM tag key.`,
      );
    }
    if (!access.namespacePrefix?.includes(PRINCIPAL_TAG_VARIABLE)) {
      Annotations.of(this).addWarningV2(
        '@aws-mdaa/bedrock-agentcore-memory:recordReadsNotActorScoped',
        `${context} binds its events to a principal tag, but its record reads are not: every session of the role can ` +
          "read every actor's records. Set namespacePrefix with a ${aws:PrincipalTag/<tag>} segment where the " +
          'strategies put the actor.',
      );
    }
  }

  /**
   * Rejects a role listed twice in accessRoles or in erasureRoles, where the second entry's grant would
   * silently widen the first's scoping, and warns when one role is in both lists, which gives it both
   * write and delete. Roles are compared by the id, arn and name written in config.
   *
   * @throws Error naming the duplicated role
   */
  private validateRoleLists(props: BedrockAgentcoreMemoryProps): void {
    const accessKeys = this.roleKeysOrThrow(props.memoryName, 'accessRoles', props.accessRoles ?? []);
    const erasureKeys = this.roleKeysOrThrow(props.memoryName, 'erasureRoles', props.erasureRoles ?? []);
    const both = [...accessKeys].filter(key => erasureKeys.has(key));
    if (both.length > 0) {
      Annotations.of(this).addWarningV2(
        '@aws-mdaa/bedrock-agentcore-memory:roleInAccessAndErasure',
        `Memory "${props.memoryName}" lists ${both.join(', ')} in both accessRoles and erasureRoles, so that role can ` +
          'both write and delete the memory.',
      );
    }
  }

  /** The config identities (`id:`, `arn:`, `name:`) of a role list. @throws Error on a duplicate */
  private roleKeysOrThrow(memoryName: string, field: string, roles: MdaaRoleRef[]): Set<string> {
    const keys = new Set<string>();
    roles.forEach(role => {
      const roleKeys = [
        role.id ? `id:${role.id}` : undefined,
        role.arn ? `arn:${role.arn}` : undefined,
        role.name ? `name:${role.name}` : undefined,
      ].filter((key): key is string => key !== undefined);
      const duplicate = roleKeys.find(key => keys.has(key));
      if (duplicate) {
        throw new Error(
          `Memory "${memoryName}" lists ${duplicate} more than once in ${field}. Each role needs one entry: a second ` +
            "entry's grant applies alongside the first and widens its scoping.",
        );
      }
      roleKeys.forEach(key => keys.add(key));
    });
    return keys;
  }

  /**
   * Attaches one policy per access role: events (optionally bound to the caller's actor tag), record
   * reads (optionally confined to a namespace prefix), and key use through AgentCore.
   *
   * @returns the resolved roles, for the resource policy
   */
  private grantAccessRoles(props: BedrockAgentcoreMemoryL3ConstructProps): MdaaResolvableRole[] {
    return (props.accessRoles ?? []).map(access => {
      const { namespacePrefix, actorIdFromPrincipalTag, ...roleRef } = access;
      const roleKey = this.roleRefKey(roleRef);
      const refId = `memory-${props.memoryName}-access-${roleKey}`;
      const resolved = this.resolveMutableRole('accessRoles', roleRef, refId);
      new MdaaManagedPolicy(this, `MemoryAccessPolicy-${roleKey}`, {
        managedPolicyName: `bedrock-agentcore-memory-access-${props.memoryName}-${roleKey}`,
        naming: props.naming,
        roles: [resolved.role(refId)],
        statements: [
          new PolicyStatement({
            sid: 'MemoryEvents',
            effect: Effect.ALLOW,
            actions: [...MEMORY_EVENT_ACTIONS],
            resources: [this.memory.attrMemoryArn],
            conditions: actorIdFromPrincipalTag
              ? { StringEquals: { 'bedrock-agentcore:actorId': `\${aws:PrincipalTag/${actorIdFromPrincipalTag}}` } }
              : undefined,
          }),
          new PolicyStatement({
            sid: 'MemoryRecordReads',
            effect: Effect.ALLOW,
            actions: namespacePrefix
              ? [...MEMORY_NAMESPACE_SCOPED_RECORD_READ_ACTIONS]
              : [...MEMORY_RECORD_READ_ACTIONS],
            resources: [this.memory.attrMemoryArn],
            conditions: namespacePrefix
              ? { StringLike: { 'bedrock-agentcore:namespace': `${namespacePrefix}*` } }
              : undefined,
          }),
          // A read by hierarchy path carries bedrock-agentcore:namespacePath rather than namespace, so a
          // prefix-scoped role needs this second statement to list or search its own subtree by path.
          ...(namespacePrefix
            ? [
                new PolicyStatement({
                  sid: 'MemoryRecordReadsByPath',
                  effect: Effect.ALLOW,
                  actions: [...MEMORY_NAMESPACE_SCOPED_RECORD_READ_ACTIONS],
                  resources: [this.memory.attrMemoryArn],
                  conditions: { StringLike: { 'bedrock-agentcore:namespacePath': `${namespacePrefix}*` } },
                }),
              ]
            : []),
          this.callerKeyUseStatement(props.kmsKey),
        ],
      });
      return resolved;
    });
  }

  /**
   * Attaches one policy per erasure role: the delete actions and the list actions needed to find what
   * to delete, and key use through AgentCore.
   *
   * @returns the resolved roles, for the resource policy
   */
  private grantErasureRoles(props: BedrockAgentcoreMemoryL3ConstructProps): MdaaResolvableRole[] {
    return (props.erasureRoles ?? []).map(roleRef => {
      const roleKey = this.roleRefKey(roleRef);
      const refId = `memory-${props.memoryName}-erasure-${roleKey}`;
      const resolved = this.resolveMutableRole('erasureRoles', roleRef, refId);
      new MdaaManagedPolicy(this, `MemoryErasurePolicy-${roleKey}`, {
        managedPolicyName: `bedrock-agentcore-memory-erasure-${props.memoryName}-${roleKey}`,
        naming: props.naming,
        roles: [resolved.role(refId)],
        statements: [
          new PolicyStatement({
            sid: 'MemoryErasure',
            effect: Effect.ALLOW,
            actions: [...MEMORY_ERASURE_ACTIONS],
            resources: [this.memory.attrMemoryArn],
          }),
          this.callerKeyUseStatement(props.kmsKey),
        ],
      });
      return resolved;
    });
  }

  /**
   * A short key for a role reference, from its config identity. Keying a role's policy by it rather than
   * by list position means removing or reordering one role leaves every other role's policy unchanged.
   * The identity is resolved first, because a reference read from SSM is a token whose string form
   * depends on the order tokens were created in.
   */
  private roleRefKey(roleRef: MdaaRoleRef): string {
    const identity = JSON.stringify(Stack.of(this).resolve(roleRefIdentity(roleRef)));
    return createHash('sha256').update(identity).digest('hex').slice(0, 8);
  }

  /**
   * Resolves a role reference that MDAA must attach a policy to.
   *
   * @throws Error for an SSO-managed or cross-account role, which cannot take a policy from this stack
   */
  private resolveMutableRole(field: string, roleRef: MdaaRoleRef, refId: string): MdaaResolvableRole {
    const resolved = this.props.roleHelper.resolveRoleRefWithRefId(roleRef, refId);
    if (resolved.immutable()) {
      throw new Error(
        `Memory "${this.props.memoryName}" ${field} references an SSO-managed, cross-account or immutable role ` +
          `(${roleRef.arn ?? roleRef.name ?? roleRef.id}), which cannot take a policy from this stack. Grant it access ` +
          'with a policy owned by its account.',
      );
    }
    return resolved;
  }

  /**
   * Key use for a data-plane caller: the service encrypts and decrypts with the caller's credentials,
   * so the request carries kms:ViaService for AgentCore, which confines the grant to that path.
   */
  private callerKeyUseStatement(kmsKey: IKey): PolicyStatement {
    return new PolicyStatement({
      sid: 'MemoryKeyUseViaAgentCore',
      effect: Effect.ALLOW,
      actions: [...MEMORY_CALLER_KMS_ACTIONS],
      resources: [kmsKey.keyArn],
      conditions: { StringEquals: { 'kms:ViaService': `bedrock-agentcore.${this.region}.amazonaws.com` } },
    });
  }

  /**
   * Attaches the resource-based policy that denies every data-plane action to principals outside the
   * listed roles, retained like the memory. AWS service principals are exempt, so the service's own
   * calls are unaffected; a service acting with a caller's credentials is still evaluated as that caller.
   */
  private createResourcePolicy(listedRoles: MdaaResolvableRole[]): void {
    const roleArns = Array.from(new Set(listedRoles.map(role => role.arn())));
    const policy = {
      Version: '2012-10-17',
      Statement: [
        {
          Sid: 'DenyUnlistedPrincipals',
          Effect: 'Deny',
          Principal: '*',
          Action: [...MEMORY_DATA_PLANE_ACTIONS],
          Resource: this.memory.attrMemoryArn,
          Condition: {
            ArnNotEquals: { 'aws:PrincipalArn': roleArns },
            BoolIfExists: { 'aws:PrincipalIsAWSService': 'false' },
          },
        },
      ],
    };
    const resourcePolicy = new CfnResourcePolicy(this, 'MemoryResourcePolicy', {
      resourceArn: this.memory.attrMemoryArn,
      policy: Stack.of(this).toJsonString(policy),
    });
    // Retained with the memory, so a memory removed from config, or a deleted stack, does not leave the
    // retained memory readable by every principal with broad IAM permissions.
    resourcePolicy.applyRemovalPolicy(RemovalPolicy.RETAIN);
  }

  /**
   * Provisions the CMK-encrypted, PII-masked vended log delivery of the memory's application logs. The
   * key's provisioner owns the CloudWatch Logs and `delivery.logs.amazonaws.com` key grants. No-op when
   * `logDelivery.enabled` is `false`.
   */
  private createLogDelivery(props: BedrockAgentcoreMemoryL3ConstructProps): void {
    if (props.logDelivery?.enabled === false) {
      return;
    }
    createMdaaVendedLogDelivery(this, {
      encryptionKey: props.kmsKey,
      logGroupNamePathPrefix: '/aws/vendedlogs/bedrock-agentcore/memory/APPLICATION_LOGS/',
      // Prefixed so the delivery source/destination and log-group parameter names never collide with a
      // same-named gateway or knowledge base in the module.
      resourceName: `memory-${props.memoryName}`,
      resourceArn: this.memory.attrMemoryArn,
      logType: 'APPLICATION_LOGS',
      retention: props.logDelivery?.logRetentionDays,
      naming: props.naming,
      idPrefix: 'memory-',
      dataProtection: {
        policyName: 'agentcore-memory-data-protection',
        additionalIdentifiers: props.logDelivery?.dataProtection?.additionalIdentifiers,
      },
    });
  }
}

/** A role reference's config identity: its `id`, else its `arn`, else its `name`. */
function roleRefIdentity(roleRef: MdaaRoleRef): string {
  if (roleRef.id) {
    return `id:${roleRef.id}`;
  }
  if (roleRef.arn) {
    return `arn:${roleRef.arn}`;
  }
  return `name:${roleRef.name}`;
}

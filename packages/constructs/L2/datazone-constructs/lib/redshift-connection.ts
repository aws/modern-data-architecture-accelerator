/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { MdaaConstructProps, MdaaNagSuppressions } from '@aws-mdaa/construct';
import { MdaaResourceType } from '@aws-mdaa/naming';
import { Aws, Stack, Token } from 'aws-cdk-lib';
import { CfnConnection, CfnConnectionProps } from 'aws-cdk-lib/aws-datazone';
import { PolicyStatement, Role } from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';
import { dataZoneResourceName, isUnresolvedAtSynth } from './utils';

/** How a Redshift connection authenticates to the warehouse. */
export type RedshiftAuthenticationType = 'secret' | 'usernamePassword' | 'iam' | 'idc';

/**
 * Authentication for a Redshift connection. `type` selects the mode, and each mode accepts only
 * its own fields: `secretArn` (and optionally `secretKmsKeyArn`) for `secret`, `username` and
 * `password` for `usernamePassword`, and none for `iam` or `idc`. Changing `type` on a deployed
 * connection needs a new connection key: `idc` forces replacement, and DataZone cannot remove
 * stored credentials from an existing connection. With a `nameOverride` set, change it in the
 * same deploy too, since connection names are unique per project and the new connection is
 * created before the old one is deleted.
 */
export interface RedshiftConnectionAuthenticationProps {
  /**
   * Authentication mode. `secret` uses the database user stored in a Secrets Manager secret,
   * and is the only mode a subscription target accepts. `usernamePassword` has DataZone store
   * the given credentials in Secrets Manager. `iam` authenticates each project member as
   * `IAMR:<identity>`. `idc` enables trusted identity propagation, so queries run as the
   * member's IAM Identity Center identity; it requires the project and the warehouse to be in
   * the same account.
   *
   * Use cases: Publishing and subscribing with a fixed database user (secret); Per-user
   * querying without managed passwords (iam); Per-user fine-grained access with SSO (idc)
   *
   * AWS: AWS::DataZone::Connection Props.RedshiftProperties.Credentials and EnableTrustedIdentityPropagation
   *
   * Validation: Optional; 'secret' | 'usernamePassword' | 'iam' | 'idc'
   *
   * @default secret
   */
  readonly type?: RedshiftAuthenticationType;
  /**
   * ARN of the Secrets Manager secret holding the database user's credentials. The project role
   * reads it through the `AmazonDataZoneProject=<projectId>` or
   * `for-use-with-all-datazone-projects=true` tag, and the manage-access role through the
   * `AmazonDataZoneDomain=<domainId>` tag. Fulfilling subscriptions to assets published over this
   * connection requires `AmazonDataZoneProject=<projectId>`, which the all-projects tag does not
   * satisfy. DataZone reads the secret as the project role when it creates a Redshift data source
   * on this connection, so behind a data source it must be readable when the module deploys.
   *
   * Use cases: Fixed database user for data sources, datashares and subscription targets
   *
   * AWS: AWS::DataZone::Connection Props.RedshiftProperties.Credentials.SecretArn
   *
   * Validation: Required for `secret`, not allowed otherwise; Secrets Manager secret ARN
   */
  readonly secretArn?: string;
  /**
   * ARN of the customer-managed KMS key that encrypts `secretArn`. When set, the project's
   * user role is granted `kms:Decrypt` on this key for calls made through Secrets Manager. A key
   * in another account must also allow the project user role in its key policy, and can't back
   * subscriptions: the `lakeformation-settings` manage-access role is granted only its own
   * account's keys.
   *
   * Use cases: Secrets encrypted with a key owned by another team or IaC tool
   *
   * AWS: IAM policy on the project user role (kms:Decrypt, kms:ViaService condition)
   *
   * Validation: Optional, only for `secret`; KMS key ARN (not an alias)
   */
  readonly secretKmsKeyArn?: string;
  /**
   * Database user name, stored by DataZone in Secrets Manager. DataZone creates and manages
   * that secret, so its encryption key can't be chosen; to use a customer-managed key, store
   * the credentials yourself and use `secret` with `secretKmsKeyArn`.
   *
   * Use cases: Quick setups without a pre-created secret
   *
   * AWS: AWS::DataZone::Connection Props.RedshiftProperties.Credentials.UsernamePassword.Username
   *
   * Validation: Required for `usernamePassword`, not allowed otherwise; 1-127 characters, no whitespace
   */
  readonly username?: string;
  /**
   * Database password, as a CloudFormation dynamic reference to Secrets Manager
   * (`{{resolve:secretsmanager:...}}`), so no password lands in config or in the synthesized
   * template. A literal value is rejected, and so is an `ssm:` reference, whose resolved value
   * CloudFormation shows to anyone who can describe the stack.
   *
   * Use cases: Quick setups without a pre-created secret
   *
   * AWS: AWS::DataZone::Connection Props.RedshiftProperties.Credentials.UsernamePassword.Password
   *
   * Validation: Required for `usernamePassword`, not allowed otherwise; `{{resolve:secretsmanager:...}}` reference
   */
  readonly password?: string;
}

/**
 * An existing Redshift Serverless workgroup or provisioned cluster to connect a project to.
 * Exactly one of `workgroupName` or `clusterName` is required. Values unresolved at synth (SSM
 * references) skip their format checks.
 */
export interface RedshiftConnectionProps {
  /**
   * Name of the Redshift Serverless workgroup. Mutually exclusive with `clusterName`.
   *
   * Use cases: Bring-your-own Redshift Serverless warehouse
   *
   * AWS: AWS::DataZone::Connection Props.RedshiftProperties.Storage.WorkgroupName
   *
   * Validation: Exactly one of workgroupName or clusterName; 3-64 characters matching `^[a-z0-9-]+$`
   */
  readonly workgroupName?: string;
  /**
   * Identifier of the provisioned Redshift cluster. Mutually exclusive with `workgroupName`.
   *
   * Use cases: Bring-your-own provisioned Redshift cluster
   *
   * AWS: AWS::DataZone::Connection Props.RedshiftProperties.Storage.ClusterName
   *
   * Validation: Exactly one of workgroupName or clusterName; 1-63 characters matching `^[a-z0-9-]+$`
   */
  readonly clusterName?: string;
  /**
   * Endpoint host name of the workgroup or cluster. DataZone requires it even though the
   * workgroup or cluster name already identifies the warehouse.
   *
   * Use cases: Connecting to the warehouse endpoint
   *
   * AWS: AWS::DataZone::Connection Props.RedshiftProperties.Host
   *
   * Validation: Required; 1-256 characters, no whitespace
   */
  readonly host: string;
  /**
   * Endpoint port of the workgroup or cluster.
   *
   * AWS: AWS::DataZone::Connection Props.RedshiftProperties.Port
   *
   * Validation: Optional; integer 1-65535
   *
   * @TJS-type integer
   * @minimum 1
   * @maximum 65535
   * @default 5439
   */
  readonly port?: number;
  /**
   * Database the connection opens. Redshift data sources on this connection must filter on
   * this database, and subscription targets on it materialize subscribed tables in it. Changes
   * update the connection in place.
   *
   * Use cases: Per-environment database names (e.g. `dev` vs `prd`)
   *
   * AWS: AWS::DataZone::Connection Props.RedshiftProperties.DatabaseName
   *
   * Validation: Required; 1-64 characters matching `^[a-z0-9_-]+$`
   */
  readonly databaseName: string;
  /**
   * How the connection authenticates to Redshift.
   *
   * Use cases: Fixed database user; Per-user IAM or IAM Identity Center access
   *
   * AWS: AWS::DataZone::Connection Props.RedshiftProperties.Credentials
   *
   * Validation: Required; RedshiftConnectionAuthenticationProps
   */
  readonly authentication: RedshiftConnectionAuthenticationProps;
}

/** Properties for `MdaaDatazoneRedshiftConnection`. */
export interface MdaaDatazoneRedshiftConnectionProps extends MdaaConstructProps {
  /** Name used to generate the DataZone connection's resource name. */
  readonly name: string;
  /**
   * Connection name to use verbatim instead of the generated one. Changing it replaces the
   * connection, giving it a new ID.
   */
  readonly nameOverride?: string;
  /** Description of the connection, shown in the SageMaker Unified Studio portal. At most 128 characters. */
  readonly description?: string;
  /** DataZone domain ID in which the connection is created. */
  readonly domainIdentifier: string;
  /** DataZone project ID that will own the connection. */
  readonly projectIdentifier: string;
  /** ID of the project's Tooling environment, in which the connection is created. */
  readonly environmentIdentifier: string;
  /** The warehouse to connect to and how to authenticate. */
  readonly redshift: RedshiftConnectionProps;
  /**
   * ARN of the IAM role DataZone assumes to reach a warehouse in another account. Not
   * supported with `authentication.type: idc`, which requires the project and the warehouse to
   * be in the same account.
   */
  readonly accessRoleArn?: string;
  /**
   * ARN of the role to grant `kms:Decrypt` on `redshift.authentication.secretKmsKeyArn`,
   * typically the project's environment user role.
   */
  readonly grantDecryptRoleArn?: string;
}

type AuthenticationField = Exclude<keyof RedshiftConnectionAuthenticationProps, 'type'>;

const AUTHENTICATION_FIELDS: ReadonlyArray<AuthenticationField> = [
  'secretArn',
  'secretKmsKeyArn',
  'username',
  'password',
];

/** Fields each authentication mode requires, and the optional ones it also accepts. */
const AUTHENTICATION_MODES: {
  [type in RedshiftAuthenticationType]: { required: AuthenticationField[]; optional: AuthenticationField[] };
} = {
  secret: { required: ['secretArn'], optional: ['secretKmsKeyArn'] },
  usernamePassword: { required: ['username', 'password'], optional: [] },
  iam: { required: [], optional: [] },
  idc: { required: [], optional: [] },
};

/** A format-checked connection field. */
type CheckedField =
  | 'workgroupName'
  | 'clusterName'
  | 'host'
  | 'databaseName'
  | 'accessRoleArn'
  | 'secretArn'
  | 'secretKmsKeyArn'
  | 'username';

/**
 * CloudFormation constraints of the checked fields. ARN partition and account are not checked, so
 * placeholder ARNs (e.g. test partitions) still validate.
 */
const FIELD_FORMATS: { [field in CheckedField]: { pattern: RegExp; rule: string } } = {
  workgroupName: { pattern: /^[a-z0-9-]{3,64}$/, rule: '3-64 characters matching ^[a-z0-9-]+$' },
  clusterName: { pattern: /^[a-z0-9-]{1,63}$/, rule: '1-63 characters matching ^[a-z0-9-]+$' },
  host: { pattern: /^\S{1,256}$/, rule: '1-256 characters without whitespace' },
  databaseName: { pattern: /^[a-z0-9_-]{1,64}$/, rule: '1-64 characters matching ^[a-z0-9_-]+$' },
  accessRoleArn: { pattern: /^arn:[\w-]+:iam::[\w-]+:role\/[\w+=,.@/-]+$/, rule: 'an IAM role ARN' },
  secretArn: { pattern: /^arn:[\w-]+:secretsmanager:[\w-]+:[\w-]+:secret:\S+$/, rule: 'a Secrets Manager secret ARN' },
  secretKmsKeyArn: { pattern: /^arn:[\w-]+:kms:[\w-]+:[\w-]+:key\/\S+$/, rule: 'a KMS key ARN (not an alias)' },
  username: { pattern: /^\S{1,127}$/, rule: '1-127 characters without whitespace' },
};
const SECRETS_MANAGER_REFERENCE_PREFIX = '{{resolve:secretsmanager:';
const SECRETS_MANAGER_REFERENCE = /^\{\{resolve:secretsmanager:[^{}]+\}\}$/;
const MAX_DESCRIPTION_LENGTH = 128;
const MAX_PORT = 65535;

/** Throws unless `value` is unset, unresolved at synth, or matches the field's CloudFormation constraint. */
function checkFormat(context: string, field: CheckedField, value: string | undefined): void {
  const format = FIELD_FORMATS[field];
  if (value === undefined || isUnresolvedAtSynth(value) || format.pattern.test(value)) {
    return;
  }
  throw new Error(`${context}: '${field}' value '${value}' is invalid; expected ${format.rule}.`);
}

function validateStorage(context: string, redshift: RedshiftConnectionProps): void {
  if ((redshift.workgroupName === undefined) === (redshift.clusterName === undefined)) {
    throw new Error(`${context}: specify exactly one of 'workgroupName' or 'clusterName'.`);
  }
  checkFormat(context, 'workgroupName', redshift.workgroupName);
  checkFormat(context, 'clusterName', redshift.clusterName);
}

function validateEndpoint(context: string, redshift: RedshiftConnectionProps): void {
  checkFormat(context, 'host', redshift.host);
  checkFormat(context, 'databaseName', redshift.databaseName);
  const port = redshift.port;
  if (port !== undefined && !Token.isUnresolved(port) && !(Number.isInteger(port) && port >= 1 && port <= MAX_PORT)) {
    throw new Error(`${context}: 'port' value '${port}' is invalid; expected an integer from 1 to ${MAX_PORT}.`);
  }
}

/**
 * Whether `password` is a Secrets Manager dynamic reference. A token (an `ssm:` reference from config,
 * or `SecretValue.secretsManager(...).unsafeUnwrap()` from a programmatic caller) is resolved first, so
 * one that resolves to a template parameter or any other value is rejected.
 */
function isSecretsManagerReference(scope: Construct, password: string): boolean {
  if (!Token.isUnresolved(password)) {
    return SECRETS_MANAGER_REFERENCE.test(password);
  }
  const resolved: unknown = Stack.of(scope).resolve(password);
  // A reference to a secret whose ARN is itself a token resolves to an Fn::Join around the prefix.
  return typeof resolved === 'string'
    ? SECRETS_MANAGER_REFERENCE.test(resolved)
    : JSON.stringify(resolved).includes(SECRETS_MANAGER_REFERENCE_PREFIX);
}

function validatePassword(scope: Construct, context: string, password: string | undefined): void {
  if (password === undefined || isSecretsManagerReference(scope, password)) {
    return;
  }
  throw new Error(
    `${context}: 'password' must be a CloudFormation dynamic reference to Secrets Manager ` +
      `(${SECRETS_MANAGER_REFERENCE_PREFIX}...}}), so no password lands in config or in the synthesized template.`,
  );
}

/** Validates the authentication block, and the access role against it, and returns its effective mode. */
function validateAuthentication(
  scope: Construct,
  context: string,
  props: MdaaDatazoneRedshiftConnectionProps,
): RedshiftAuthenticationType {
  const auth = props.redshift.authentication;
  const type = auth.type ?? 'secret';
  const mode = Object.prototype.hasOwnProperty.call(AUTHENTICATION_MODES, type)
    ? AUTHENTICATION_MODES[type]
    : undefined;
  if (!mode) {
    throw new Error(
      `${context}: 'authentication.type' '${type}' is invalid; expected one of ${Object.keys(AUTHENTICATION_MODES).join(', ')}.`,
    );
  }
  const allowed = new Set<AuthenticationField>([...mode.required, ...mode.optional]);
  const unexpected = AUTHENTICATION_FIELDS.filter(field => auth[field] !== undefined && !allowed.has(field));
  if (unexpected.length > 0) {
    throw new Error(`${context}: [${unexpected.join(', ')}] cannot be set with 'authentication.type: ${type}'.`);
  }
  const missing = mode.required.filter(field => auth[field] === undefined);
  if (missing.length > 0) {
    throw new Error(`${context}: 'authentication.type: ${type}' requires [${missing.join(', ')}].`);
  }
  checkFormat(context, 'accessRoleArn', props.accessRoleArn);
  if (type === 'idc' && props.accessRoleArn !== undefined) {
    throw new Error(
      `${context}: an access role cannot be combined with 'authentication.type: idc'; trusted identity ` +
        'propagation requires the project and the Redshift warehouse to be in the same account.',
    );
  }
  checkFormat(context, 'secretArn', auth.secretArn);
  checkFormat(context, 'secretKmsKeyArn', auth.secretKmsKeyArn);
  checkFormat(context, 'username', auth.username);
  validatePassword(scope, context, auth.password);
  return type;
}

function credentialsFor(
  type: RedshiftAuthenticationType,
  auth: RedshiftConnectionAuthenticationProps,
): CfnConnection.RedshiftCredentialsProperty | undefined {
  if (type === 'secret') {
    return { secretArn: auth.secretArn };
  }
  if (type === 'usernamePassword' && auth.username !== undefined && auth.password !== undefined) {
    return { usernamePassword: { username: auth.username, password: auth.password } };
  }
  // iam and idc store no credentials: each member authenticates with their own identity.
  return undefined;
}

/**
 * A construct which creates a DataZone Connection to an existing Redshift Serverless workgroup or
 * provisioned cluster, in a SageMaker Unified Studio project's Tooling environment. The connection
 * can back Redshift data sources and, when it authenticates with a secret, Redshift subscription
 * targets. When the connection secret is encrypted with a customer-managed key, grants the
 * project's user role `kms:Decrypt` on that key, scoped to calls made through Secrets Manager.
 */
export class MdaaDatazoneRedshiftConnection extends Construct {
  /** Port used when `redshift.port` is omitted. */
  public static readonly DEFAULT_PORT = 5439;

  public readonly connection: CfnConnection;
  /** The connection's ID. A connection's `Ref` is `<domainId>|<connectionId>`, which a data source can't use. */
  public readonly connectionId: string;
  /** The connection's effective authentication mode. */
  public readonly authenticationType: RedshiftAuthenticationType;
  /** The warehouse properties the connection was created with. */
  public readonly redshift: RedshiftConnectionProps;

  constructor(scope: Construct, id: string, props: MdaaDatazoneRedshiftConnectionProps) {
    super(scope, id);
    const context = `Redshift connection '${props.name}'`;
    const redshift = props.redshift;
    validateStorage(context, redshift);
    validateEndpoint(context, redshift);
    this.authenticationType = validateAuthentication(this, context, props);
    if (
      props.description !== undefined &&
      !isUnresolvedAtSynth(props.description) &&
      props.description.length > MAX_DESCRIPTION_LENGTH
    ) {
      throw new Error(`${context}: 'description' must be at most ${MAX_DESCRIPTION_LENGTH} characters.`);
    }
    this.redshift = redshift;

    const connectionProps: CfnConnectionProps = {
      domainIdentifier: props.domainIdentifier,
      projectIdentifier: props.projectIdentifier,
      environmentIdentifier: props.environmentIdentifier,
      name: dataZoneResourceName({
        resourceType: 'connection',
        context,
        generatedName: props.naming.withResourceType(MdaaResourceType.DATAZONE_CONNECTION).resourceName(props.name, 64),
        nameOverride: props.nameOverride,
      }),
      description: props.description,
      enableTrustedIdentityPropagation: this.authenticationType === 'idc' ? true : undefined,
      awsLocation: props.accessRoleArn ? { accessRole: props.accessRoleArn } : undefined,
      props: {
        redshiftProperties: {
          storage: redshift.workgroupName
            ? { workgroupName: redshift.workgroupName }
            : { clusterName: redshift.clusterName },
          host: redshift.host,
          port: redshift.port ?? MdaaDatazoneRedshiftConnection.DEFAULT_PORT,
          databaseName: redshift.databaseName,
          credentials: credentialsFor(this.authenticationType, redshift.authentication),
        },
      },
    };
    this.connection = new CfnConnection(this, 'connection', connectionProps);
    this.connectionId = this.connection.attrConnectionId;

    const keyArn = redshift.authentication.secretKmsKeyArn;
    if (keyArn && props.grantDecryptRoleArn) {
      this.grantSecretKeyDecrypt(props.grantDecryptRoleArn, keyArn);
    }
  }

  private grantSecretKeyDecrypt(roleArn: string, keyArn: string): void {
    const role = Role.fromRoleArn(this, 'grant-role', roleArn, { mutable: true });
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ['kms:Decrypt'],
        resources: [keyArn],
        conditions: { StringEquals: { 'kms:ViaService': `secretsmanager.${Aws.REGION}.amazonaws.com` } },
      }),
    );
    const inlinePolicyReason =
      'Inline policy is specific to this role and the single KMS key encrypting this connection secret: the ' +
      'grant is applied via role.addToPrincipalPolicy() on a role imported with Role.fromRoleArn(..., ' +
      '{ mutable: true }), which necessarily produces a role-scoped inline policy, and it is removed with the connection.';
    MdaaNagSuppressions.addCodeResourceSuppressions(
      role,
      [
        { id: 'NIST.800.53.R5-IAMNoInlinePolicy', reason: inlinePolicyReason },
        { id: 'HIPAA.Security-IAMNoInlinePolicy', reason: inlinePolicyReason },
        { id: 'PCI.DSS.321-IAMNoInlinePolicy', reason: inlinePolicyReason },
      ],
      true,
    );
  }
}

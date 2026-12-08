# Construct Overview

The Bedrock Builder CDK L3 construct is used to configure and deploy a secure Bedrock Builder and associated resources.

---

## Deployed Resources

![bedrock-builder](docs/bedrock-builder.png)

- **Bedrock Builder**: Deploys Amazon Bedrock Component(s) to streamline workflows and/or automate repetitive tasks using Foundational Models
- **Bedrock Execution Policies**: For Knowledge Bases, the construct creates consolidated IAM policies per execution role:
  - **Vector Store Policy**: Permissions for Aurora PostgreSQL (rds-data, secretsmanager) or OpenSearch Serverless (aoss:APIAccessAll)
  - **Foundation Model Policy**: Permissions to invoke embedding and parsing models (bedrock:InvokeModel)
  - **Data Sync Policy**: Permissions for data source synchronization (bedrock:StartIngestionJob, GetIngestionJob, ListIngestionJobs)

  _Policies are consolidated per role - multiple KBs sharing the same role share the same 3 policies to avoid hitting the AWS limit of 10 managed policies per role._

- **Bedrock Execution Role**: Execution policies are attached to the KB execution role. This role should have Bedrock Service as a Trusted Principal.
- **Data Source Sync Lambda Roles**: Each S3 data source with `enableSync` gets a sync Lambda with its own execution role and managed policy: `bedrock:StartIngestionJob` on its knowledge base, `kms:Decrypt` and `kms:GenerateDataKey` on the module key, and log writes to its own log group. `syncLambdaRoleArn` applies only to `enableMultiSync`.
- **Bedrock KMS Key**: Encrypt Bedrock resources with the KMS Key. One will be generated if a KMS key is not provided as part of Configuration
- **Lambdas**: (Optional) Allows you to generate Lambda Layer, Lambda Function or both, which gateway targets, gateway interceptors, and knowledge base custom transformations reference with the `generated-function:<name>` prefix. (_Refer: [MDAA DataOps-LambdaFunctions](../../dataops/dataops-lambda-l3-construct/README.md)_)
  - **Lambda Layers** - Lambda layers which can be used in Lambda functions (inside or outside of this config).
  - **Lambda Functions** - Lambda function(s) for gateway tools, interceptors, and knowledge base transformations
    - May be optionally VPC bound with configurable VPC, Subnet, and Security Group Parameters

    - Can use an existing security group (from Project, for instance), or create a new security group per function
    - If creating a per-function security group:
      - All egress allowed by default (configurable)
      - No ingress allowed (not configurable)

- **Bedrock Guardrail**: (Optional) Deploys Bedrock Guardrails, which a harness can reference by `config:<name>`, optionally with immutable numbered versions (`versionPublishing`). See [Guardrail versions](../../../../apps/ai/bedrock-builder-app/README.md#guardrail-versions).
  - A guardrail that sets `interventionAlarm` gets CloudWatch alarms on its intervention count and/or rate, across every guardrail version. Every such alarm notifies the module-level `guardrailAlarms` target: an existing SNS topic, or a topic the module creates, encrypted with the module KMS key, with optional email subscriptions. See [Guardrail intervention alarms](../../../../apps/ai/bedrock-builder-app/README.md#guardrail-intervention-alarms).

- **OpenSearch Serverless VPC Endpoints**: For OpenSearch Serverless vector stores, the construct automatically creates VPC endpoints for secure connectivity. If you already have an existing VPC endpoint for OpenSearch Serverless in your VPC, you can provide the endpoint ID and security group ID in the vector store configuration to reuse it instead of creating a new one. This prevents deployment failures when a VPC endpoint already exists.

- **AgentCore Harness(es)**: (Optional) Deploys one or more [`AWS::BedrockAgentCore::Harness`](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/harness.html) resources - a declarative agent loop (model + system prompt + tools). Configured via the top-level `harnesses` map.
  - A harness's `guardrail.id` and `tools[].agentCoreGateway.gatewayArn` may reference a guardrail or gateway defined elsewhere in the same module via a `config:<name>` reference (resolved to the live guardrail id and its published version, or `DRAFT` when it publishes none, or the live gateway ARN), or a literal id/ARN.
  - Covers model and sampling config, execution role, guardrails, session lifecycle and cost caps, `inline_function` and `agentcore_gateway` tools, VPC networking, and context truncation - see [`@aws-mdaa/bedrock-agentcore-harness-l3-construct`](../bedrock-agentcore-harness-l3-construct/README.md) for the full configuration surface.

- **AgentCore Evaluations**: (Optional) Deploys one [`AWS::BedrockAgentCore::Evaluator`](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/evaluators.html) per custom evaluator in the top-level `evaluators` map and one [`AWS::BedrockAgentCore::OnlineEvaluationConfig`](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/online-evaluations.html) per entry in `onlineEvaluations`, evaluating a harness in this module (`config:<name>`) or a runtime by id. Each online evaluation gets an execution role scoped to the agent's own log group, writes its results back to that log group, gets an alarm for publishing no scores (on unless disabled), and may alarm on score drops, all notifying the `evaluationAlarms` target. Evaluator and online evaluation names carry a hash of their configuration, so an edit replaces them instead of updating an evaluator a running evaluation has locked. Created by the [`@aws-mdaa/bedrock-agentcore-evaluation-l3-construct`](../bedrock-agentcore-evaluation-l3-construct/README.md); the builder resolves `generated-function:` references, grants AgentCore Evaluations use of the module key and owns the alarm topic. See [AgentCore evaluations](../../../../apps/ai/bedrock-builder-app/README.md#agentcore-evaluations).

- **AgentCore Memories**: (Optional) Deploys one [`AWS::BedrockAgentCore::Memory`](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/memory.html) per entry in the top-level `memories` map, encrypted with the module KMS key and retained on stack deletion, with explicit event and record expiry, least-privilege grants for its access and erasure roles, an optional resource-based policy confining it to those roles, and a PII-masked log delivery. See [`@aws-mdaa/bedrock-agentcore-memory-l3-construct`](../bedrock-agentcore-memory-l3-construct/README.md) for the full configuration surface and [AgentCore memories](../../../../apps/ai/bedrock-builder-app/README.md#agentcore-memories).

- **Knowledge Base Gateway Connector(s)**: (Optional) For each `knowledgeBase` gateway target, deploys a Lambda connector, with its own execution role and log group and optionally in your VPC, that calls `bedrock-agent-runtime:Retrieve` on one knowledge base, and registers it as a Lambda gateway target exposing a `Retrieve` tool. See [Knowledge bases through a gateway](../../../../apps/ai/bedrock-builder-app/README.md#knowledge-bases-through-a-gateway).

- **VPC Endpoint Sets**: (Optional) Deploys the interface and gateway VPC endpoints of each set in the top-level `vpcEndpoints` map, each with its own security group, via [`@aws-mdaa/vpc-endpoint-l3-construct`](../../utility/vpc-endpoint-l3-construct/README.md). Which endpoints exist is derived from the harnesses and knowledge base connectors referencing the set; the set states only which VPC it serves and how each endpoint is reached. See [VPC endpoint sets](../../../../apps/ai/bedrock-builder-app/README.md#vpc-endpoint-sets) for the config surface and what is rejected at synth.

## Configuration

### Using Existing OpenSearch Serverless VPC Endpoints

If you already have an OpenSearch Serverless VPC endpoint in your VPC, you can configure the vector store to use it instead of creating a new one. This is useful when:

- You have an existing VPC endpoint that you want to reuse across multiple deployments
- You want to avoid deployment failures caused by attempting to create duplicate VPC endpoints
- You need to manage VPC endpoints separately from your Bedrock deployment

To use an existing VPC endpoint, add the `ossVpce` property with `vpceId` and `securityGroupId` to your OpenSearch Serverless vector store configuration:

```yaml
vectorStores:
  my-vector-store:
    vectorStoreType: OPENSEARCH_SERVERLESS
    vpcId: 'vpc-1234567890abcdef0'
    subnetIds:
      - 'subnet-1234567890abcdef0'
      - 'subnet-0987654321fedcba0'
    standbyReplicas: ENABLED
    # Provide existing VPC endpoint details to reuse instead of creating new
    ossVpce:
      vpceId: 'vpce-1234567890abcdef0'
      securityGroupId: 'sg-1234567890abcdef0'
```

**Important Notes:**

- The `ossVpce` configuration is only applicable to OpenSearch Serverless vector stores (not Aurora Serverless)
- Both `vpceId` and `securityGroupId` must be provided together within `ossVpce`
- If multiple OpenSearch Serverless vector stores use the same VPC, they must all use the same existing VPC endpoint configuration or all create a new one
- The existing VPC endpoint must be configured for OpenSearch Serverless service
- The security group must allow appropriate network access for your use case

To get started, see the [sample configurations](../../../../apps/ai/bedrock-builder-app/sample_configs/).

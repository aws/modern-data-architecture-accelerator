# Construct Overview

The Bedrock AgentCore Memory L3 construct deploys a compliant [AgentCore Memory](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/memory.html): short-term events (the raw conversation turns an application writes with `CreateEvent`) and the long-term strategies that extract records from them. The [Bedrock Builder](../../../../apps/ai/bedrock-builder-app/README.md) module exposes it as the `memories` map.

---

## Deployed Resources

- **AgentCore Memory**: An `AWS::BedrockAgentCore::Memory`, encrypted with the caller's customer-managed KMS key, with `DeletionPolicy` and `UpdateReplacePolicy` `Retain`. Its ARN and id are published to SSM as `memory/<name>/arn` and `memory/<name>/id`.
- **Access and Erasure Policies**: (Optional) One customer-managed policy per `accessRoles` and `erasureRoles` entry, attached to the referenced role, scoped to this memory's ARN and to the memory key through AgentCore.
- **Resource-Based Policy**: (Optional) With `restrictToListedRoles`, an `AWS::BedrockAgentCore::ResourcePolicy` that denies the Memory data plane to every principal not listed in `accessRoles` or `erasureRoles`, retained like the memory.
- **Log Delivery**: (Optional, on by default) A CloudWatch Logs vended delivery of the memory's `APPLICATION_LOGS` into a log group encrypted with the memory key, with a data protection policy that masks PII.

---

## The actorId trust model

Memory isolates data by namespace, and the namespace is filled from the `actorId` and `sessionId` the caller passes to `CreateEvent`, `RetrieveMemoryRecords` and the other data-plane calls. Memory authenticates the caller's IAM role with SigV4, and checks these identifiers against nothing else. A caller that passes the wrong `actorId` reads or writes another actor's memory, and no error is raised.

Deriving `actorId` and `sessionId` from an authenticated identity is application work. Two settings narrow what a mistake can reach:

- `accessRoles[].namespacePrefix` confines a role's record reads to one namespace subtree, whether a read names one namespace or a hierarchy path. A segment can be `${aws:PrincipalTag/<tag>}`, which IAM fills from the calling session, so `/support/${aws:PrincipalTag/support-user}/` lets each user session read only its own records. The role then reads records by listing and searching: `GetMemoryRecord` is not granted, because a read of one record by its ID does not satisfy the namespace condition, even inside the prefix.
- `accessRoles[].actorIdFromPrincipalTag` requires the event actions' `actorId` to equal a principal tag on the calling session. It helps only when principals map to actors, such as a per-user session tagged with the user. Record reads carry no `actorId` key, so pair it with a `namespacePrefix` that uses the same tag where the strategies put the actor; synth warns when that is missing.

Against a live memory, AgentCore applies the `bedrock-agentcore:namespace` condition to `ListMemoryRecords` and `RetrieveMemoryRecords`, and the `bedrock-agentcore:actorId` condition to `CreateEvent`, `GetEvent` and `ListEvents`. IAM fills a `${aws:PrincipalTag/<tag>}` segment from the calling session, and refuses a session that lacks the tag. A read of one record by its ID does not satisfy the namespace condition, which is why `GetMemoryRecord` is not granted with a `namespacePrefix`. A read by hierarchy path (`namespacePath`) carries `bedrock-agentcore:namespacePath` instead of `namespace`, so a `namespacePrefix` also grants `ListMemoryRecords` and `RetrieveMemoryRecords` on paths under the prefix. The Service Authorization Reference lists that key on both actions; a path read inside the prefix has not yet been proven against a live memory. Test any condition you add yourself, in an SCP or an identity policy, before relying on it: a condition key the service does not send fails differently by effect. An Allow conditioned on it silently denies, and a Deny conditioned on it enforces nothing.

---

## Strategies

| `type`            | Extracts                               | Namespace rules                                             |
| ----------------- | -------------------------------------- | ----------------------------------------------------------- |
| `SEMANTIC`        | Facts                                  | -                                                           |
| `USER_PREFERENCE` | Preferences                            | -                                                           |
| `SUMMARIZATION`   | Per-session summaries                  | must include `{sessionId}`                                  |
| `EPISODIC`        | Episodes, plus reflections across them | `reflectionNamespace` required, and a prefix of `namespace` |

- **Namespaces** start and end with `/` (the normalized form Memory stores and IAM conditions match), use only letters, digits, `-`, `_` and `/`, and may use the `{actorId}`, `{sessionId}` and `{memoryStrategyId}` variables. Custom namespace variables are not supported.
- **Reflections** above `{actorId}` combine episodes of different actors.
- **`recordSchema`** puts metadata on the records a strategy produces. A field with a `definition` is inferred by the model from the conversation. A field without one is copied verbatim from the `CreateEvent` metadata of the same key, which requires `type: STRING` and `indexed: true` (at most 3 per strategy, not on `SUMMARIZATION`), and events with different values are never extracted or consolidated together. `indexed: true` adds the key to the memory's indexed keys (at most 10), which retrieval can filter on. An indexed key cannot be removed once added.

---

## Retention and deletion

Memory holds two copies of what an application writes, with separate lifetimes, and both are explicit in config:

- **`eventExpiryDays`** (required, 3-3650): how long short-term events are kept.
- **`recordExpiryDays`** (required on every strategy): how long each long-term record is kept after it is created, at least 31 days, or `never`. The service default is to keep records forever, so that choice has to be written out. `SEMANTIC` and `USER_PREFERENCE` strategies must agree on the value, as must `SUMMARIZATION` and `EPISODIC`.

How expiry behaves:

- A record's expiry is fixed when the record is created. Changing `recordExpiryDays` affects only records created afterwards.
- Changing a strategy from a number of days to `never` may not clear the expiry already set on the service. Check the strategy with `GetMemory` after the change.
- Expired records are deleted in the background, typically within a few days, and can still be returned until then.
- Expiry does not satisfy a specific erasure request. `erasureRoles` grants the explicit deletion path: `DeleteEvent`, `DeleteMemoryRecord` and `BatchDeleteMemoryRecords`, plus `ListActors`, `ListSessions`, `ListEvents` and `ListMemoryRecords` to find what to delete. Each call is a CloudTrail data event once the trail logs `AWS::BedrockAgentCore::Memory` data events.

**Where content travels.** Long-term records are produced by an Amazon Bedrock model reading short-term events, so conversation content passes through a model on its way into durable storage. The built-in strategies use a service-managed model and prompts.

The memory is retained when it is removed from config or its stack is deleted, and events and records keep expiring on schedule. A change that replaces the memory under the same name fails instead of losing data; a change to a different KMS key is one such change. Renaming the memory creates a new, empty one and retains the old one.

The `restrictToListedRoles` resource policy is retained with the memory, so a removed memory still denies its data plane to unlisted principals. Turning `restrictToListedRoles` off therefore leaves the policy in place as well; remove it with `DeleteResourcePolicy`, a control-plane call the policy does not deny. The access and erasure policies and the log delivery are not retained: once a memory leaves config, no role the module granted can reach it, and its logs stop. Finish any erasure before removing a memory from config.

---

## Access

| Field          | Grants                                                                                                                                                            | On             |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `accessRoles`  | `CreateEvent`, `GetEvent`, `ListEvents`, `RetrieveMemoryRecords`, `ListMemoryRecords`, and `GetMemoryRecord` unless `namespacePrefix` is set                      | this memory    |
| `erasureRoles` | the deletion path above                                                                                                                                           | this memory    |
| both           | `kms:Decrypt`, `kms:GenerateDataKey`, `kms:GenerateDataKeyWithoutPlaintext`, `kms:DescribeKey` with `kms:ViaService` = `bedrock-agentcore.<region>.amazonaws.com` | the memory key |

No role gets control-plane actions, and an agent role does not get delete actions. An erasure role can read content, because `ListEvents` and `ListMemoryRecords` return conversation text and extracted records, which it needs to find what to delete. Treat it as privileged, and use a dedicated role rather than one of the module's `dataAdminRoles`, which administer the memory without data-plane access. Roles must be in the deploying account and must not be SSO-managed, because the construct attaches a policy to them.

`restrictToListedRoles` adds a resource-based policy that denies the data plane to every principal except the listed roles, so a grant elsewhere in the account (an administrator role, say) cannot widen access to the memory. Control-plane actions are not covered, so deployments are unaffected, and AWS service principals are exempt. The AgentCore developer guide lists Memory among the resources that take a resource-based policy, while the `PutResourcePolicy` API reference still names only Runtime and Gateway. Deploy it to a test account first.

---

## Deployment permissions

The principal that deploys the stack (the CDK CloudFormation execution role) needs:

- `bedrock-agentcore:UpdateMemoryRecordExpirySpecification`, in addition to `CreateMemory` and `UpdateMemory`, whenever a strategy sets a record expiry
- `bedrock-agentcore:AllowVendedLogDeliveryForResource` on the memory for the log delivery

An SCP or permissions boundary that omits these fails the deployment.

---

## Not supported

Custom namespace variables (`NamespaceKeys`), custom (built-in with overrides) and self-managed strategies, record streaming to Kinesis (`StreamDeliveryResources`), and Memory through an AgentCore Gateway with fine-grained access control.

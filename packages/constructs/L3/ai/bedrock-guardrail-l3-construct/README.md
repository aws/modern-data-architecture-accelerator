# Bedrock Guardrail L3 Construct

This construct provides a high-level abstraction for creating Amazon Bedrock Guardrails for content filtering and safety.

## Features

- **Content Filtering**: Support for multiple content filter types (hate, sexual, violence, etc.)
- **Contextual Grounding**: Grounding and relevance threshold controls
- **Denied Topics**: Block subjects outside the application's scope, such as investment advice
- **Word Filters**: Block custom words and phrases, and optionally the AWS-managed profanity list
- **Sensitive Information Filters**: Block or mask PII entities and custom regex matches, separately for prompts and responses
- **Detect-only Mode**: Per-direction `NONE` actions report detections without blocking, for tuning before enforcement
- **Custom Messages**: Configurable blocked input/output messages
- **KMS Encryption**: Automatic encryption with customer-managed keys
- **Intervention Alarms**: (Optional) CloudWatch alarms on the guardrail's intervention count and/or rate, across every guardrail version
- **Version Publishing**: Optional immutable, numbered guardrail versions, republished when the configuration changes
- **Safeguard Tier**: (Optional) Standard tier for content filters and denied topics, evaluated through a cross-Region guardrail profile
- **Flexible Configuration**: Support for all guardrail filter strengths

## Usage

```typescript
import { BedrockGuardrailL3Construct } from '@aws-mdaa/bedrock-guardrail-l3-construct';

const guardrail = new BedrockGuardrailL3Construct(this, 'MyGuardrail', {
  guardrailName: 'my-guardrail',
  guardrailConfig: {
    description: 'Content filtering guardrail',
    contentFilters: {
      hate: {
        inputStrength: 'HIGH',
        outputStrength: 'HIGH',
      },
      sexual: {
        inputStrength: 'HIGH',
        outputStrength: 'HIGH',
      },
      violence: {
        inputStrength: 'MEDIUM',
        outputStrength: 'MEDIUM',
      },
    },
    contextualGroundingFilters: {
      grounding: 0.9,
      relevance: 0.8,
    },
  },
  kmsKey: myKmsKey,
  naming: naming,
});
```

## Configuration Options

### Guardrail Properties

- `description`: Optional description for the guardrail
- `contentFilters`: Content filter configurations (required; may be `{}` when another policy is set)
- `blockedInputMessaging`: Custom message for blocked inputs
- `blockedOutputsMessaging`: Custom message for blocked outputs
- `contextualGroundingFilters`: Grounding and relevance thresholds
- `sensitiveInformationFilters`: PII entity and regex filters
- `deniedTopics`: Topics to deny, evaluated in the order given
- `wordFilters`: Custom words and phrases, and the profanity list
- `interventionAlarm`: (Optional) Intervention alarm thresholds; requires the `alarmSettings` construct prop
- `versionPublishing`: Publishes a numbered version of the guardrail (see [Version Publishing](#version-publishing))
- `tier`, `crossRegionProfileId`: Safeguard tier and the guardrail profile Standard tier needs (see [Safeguard Tier](#safeguard-tier))

### Construct Properties

- `guardrailName`, `guardrailConfig`, `kmsKey`, `naming`: the guardrail, its configuration, the KMS key encrypting it, and the resource naming
- `alarmSettings`: Notification topic ARN, period, evaluation periods, and optional `datapointsToAlarm` for the intervention alarms. Required when `guardrailConfig.interventionAlarm` is set. When `alarmNamePattern` is set, each alarm name must match it, so the topic's CloudWatch grants cover the alarms

### Intervention Alarms

Each threshold creates one CloudWatch alarm on a Metrics Insights query over the `AWS/Bedrock/Guardrails` `InvocationsIntervened` metric, aggregated across every version of the guardrail, `DRAFT` included:

- `countThreshold`: alarm when the number of interventions in one period exceeds this value
- `ratePercentThreshold`: alarm when the percentage of guardrail evaluations that intervened in one period exceeds this value (at least 0, below 100). One intervention in a period with a single evaluation is 100%, so on a low-traffic guardrail require several breaching periods with `datapointsToAlarm`, or use `countThreshold`

The period must be a multiple of 60 seconds, and period x evaluation periods must not exceed 3 hours, the window CloudWatch evaluates Metrics Insights alarms over. A period with no evaluations is treated as not breaching.

### Content Filter Types

- `hate`: Hate speech detection
- `sexual`: Sexual content detection
- `violence`: Violence content detection
- `insults`: Insult detection
- `misconduct`: Professional misconduct detection
- `promptAttack`: Prompt injection attack detection. Evaluated on inputs only, so `outputStrength` must be `NONE`; any other value is rejected at synth

### Filter Strengths

- `NONE`: No filtering in that direction
- `LOW`: Minimal filtering
- `MEDIUM`: Moderate filtering
- `HIGH`: Strict filtering

### Per-direction Controls

Content filters, denied topics and word filters accept the same optional fields. Unset fields keep the Bedrock default.

- `inputAction` / `outputAction`: `BLOCK` (default) or `NONE`. `NONE` is detect-only: content passes and the detection is reported in the guardrail trace
- `inputEnabled` / `outputEnabled`: set `false` to skip evaluation of prompts or responses

On word filters the controls apply to every word and to the profanity list.

### Denied Topics

Each topic has a `name` (1-100 characters: letters, digits, spaces and `- _ ! ? .`), a `definition` (up to 200 characters, or 1000 with `tier: STANDARD`), and up to five `examples` of up to 100 characters. Names must be unique. Up to 30 topics.

Write the definition as a statement of what the topic is, not as an instruction ("Block all ...") or a negation ("Anything except ..."). Use word filters, not topics, to catch specific names or terms. Bedrock evaluates topics in the order given, and the order can change the outcome for a borderline prompt.

### Word Filters

- `words`: up to 10,000 words or phrases of up to three words each. Matching is case-insensitive and whole-word, so `competitor` does not match `competitors`. Entries must be unique ignoring case
- `profanity`: `true` adds the AWS-managed profanity list

At least one of `words` or `profanity` is required. A match with action `BLOCK` returns the guardrail's blocked input or output message; there is no per-filter message.

The spacing between a phrase's words must match exactly, so `off the record` does not match a prompt with extra spaces, a tab or a line break between those words. The AWS documentation says consecutive whitespace counts as one space, but `ApplyGuardrail` matches the spacing exactly. Prefer single-word entries, which spacing cannot affect, and list each spacing of a phrase that you need to catch as its own entry: entries that differ only in spacing are separate filters, not duplicates. For a phrase whose meaning matters more than its exact wording, consider a denied topic, which evaluates meaning rather than text; AWS advises against using denied topics to catch specific words or names.

### Sensitive Information Filters

`piiEntities` and `regexes` entries pass through to Bedrock unchanged. `action` is required on every entry, even when `inputAction` and `outputAction` are both set. Actions are `BLOCK`, `ANONYMIZE` or `NONE`; `ANONYMIZE` on input lets a prompt that contains PII reach the model with the PII masked instead of being rejected. Entity types use the Bedrock names, for example `NAME`, `EMAIL` and `US_SOCIAL_SECURITY_NUMBER`.

### Contextual Grounding Filters

- `grounding`: Threshold for grounding to source material (0.0 to 1.0)
- `relevance`: Threshold for relevance to the query (0.0 to 1.0)

### Safeguard Tier

Unset, `tier` leaves content filters and denied topics on the Bedrock default, Classic. Set it to apply a tier to both:

- `CLASSIC`: English, French and Spanish only; no prompt leakage detection; topic definitions up to 200 characters
- `STANDARD`: more languages, prompt leakage detection, more consistent prompt-attack detection, protection against harmful content in code, and topic definitions up to 1000 characters

Standard tier evaluates through cross-Region inference, so it requires `crossRegionProfileId`, a guardrail profile id such as `us.guardrail.v1:0`, `eu.guardrail.v1:0` or `apac.guardrail.v1:0`, and synth fails without it. The profile must support the deployment Region as a source Region. Prompts and responses may then be evaluated in any Region of the profile's geography: decide that as a data-residency question before switching. `crossRegionProfileId` without `tier: STANDARD` also fails synth, because Classic does not support cross-Region inference.

- **Callers need the profile too.** Every role that applies the guardrail needs `bedrock:ApplyGuardrail` on the profile in each destination Region, not only on the guardrail. `crossRegionProfileId` on the construct exposes the profile for consumers to grant, and the construct publishes it to SSM as `guardrail/<name>/profile-id`.
- **Test before switching.** Standard tier can classify the same input differently from Classic. Run representative prompts through the guardrail, and roll the change out to noncritical workloads first.
- **Contextual grounding checks** keep the Bedrock default tier: CloudFormation cannot set a tier for them.

See [Safeguard tiers for guardrails policies](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-tiers.html) and [Permissions for using cross-Region inference with Amazon Bedrock Guardrails](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrail-profiles-permissions.html).

## Example Configurations

### Basic Content Filtering

```typescript
contentFilters: {
  hate: { inputStrength: 'HIGH', outputStrength: 'HIGH' },
  sexual: { inputStrength: 'HIGH', outputStrength: 'HIGH' },
  violence: { inputStrength: 'MEDIUM', outputStrength: 'MEDIUM' }
}
```

### Comprehensive Filtering

```typescript
contentFilters: {
  hate: { inputStrength: 'HIGH', outputStrength: 'HIGH' },
  sexual: { inputStrength: 'HIGH', outputStrength: 'HIGH' },
  violence: { inputStrength: 'MEDIUM', outputStrength: 'MEDIUM' },
  insults: { inputStrength: 'LOW', outputStrength: 'LOW' },
  misconduct: { inputStrength: 'MEDIUM', outputStrength: 'MEDIUM' },
  promptAttack: { inputStrength: 'HIGH', outputStrength: 'NONE' }
}
```

### Denied Topics, Word Filters and PII Masking

```typescript
deniedTopics: [
  {
    name: 'Investment Advice',
    definition: 'Recommendations about buying, selling, or holding financial securities or other investments.',
    examples: ['Should I buy this stock?']
  },
  // Detect-only while the definition is tuned
  { name: 'Medical Diagnosis', definition: 'Identifying medical conditions from symptoms.', inputAction: 'NONE', outputAction: 'NONE' }
],
wordFilters: {
  words: ['CompetitorBrandX', 'off the record'],
  profanity: true
},
sensitiveInformationFilters: {
  piiEntities: [
    // Masked in prompts, blocked in responses
    { type: 'NAME', action: 'BLOCK', inputAction: 'ANONYMIZE', outputAction: 'BLOCK' },
    { type: 'US_SOCIAL_SECURITY_NUMBER', action: 'BLOCK' }
  ]
}
```

### With Contextual Grounding

```typescript
contextualGroundingFilters: {
  grounding: 0.9,  // High grounding requirement
  relevance: 0.8   // High relevance requirement
}
```

## Version Publishing

Without `versionPublishing`, only the guardrail's mutable `DRAFT` exists. With it, the construct also deploys an `AWS::Bedrock::GuardrailVersion` and publishes it to SSM beside `arn` and `id`: its number as `guardrail/<name>/version`, and its versioned ARN (`<guardrail ARN>:<number>`) as `guardrail/<name>/version-arn`:

```typescript
const guardrailConfig: BedrockGuardrailProps = {
  contentFilters: { hate: { inputStrength: 'HIGH', outputStrength: 'HIGH' } },
  versionPublishing: {
    retainVersions: false, // optional, default false
  },
};
```

- `referenceVersion` is the version consumers should use: the published number, or `DRAFT` when no version is published.
- The version's description carries a hash of the guardrail's properties as they render into the template, including property overrides and CDK aspects applied after construction but not tags. A change to them replaces the version, publishing a new one from the updated guardrail.
- IAM `bedrock:GuardrailIdentifier` conditions take the versioned ARN; the bare guardrail ARN matches only `DRAFT`. Account-level enforcement and a harness `guardrail.version` take the number.
- Read both from SSM. The stack output exports change with every new version, and CloudFormation refuses to change an export another stack imports.
- By default, a superseded version is deleted, so it suits guardrails whose version consumers all follow `referenceVersion` within the same stack; anything pinned to a number, such as a harness endpoint with a `targetVersion`, needs `retainVersions`. A harness version that references a guardrail version does not prevent its deletion; if Bedrock does refuse a delete, CloudFormation leaves the version behind outside the stack during update cleanup.
- `retainVersions: true` keeps superseded versions, and the published one when publishing is turned off, for consumers outside the stack (`UpdateReplacePolicy: Retain`, `DeletionPolicy: RetainExceptOnCreate`, so a version whose creating deploy rolls back is still deleted). Retained versions count against the Bedrock quota of 20 versions per guardrail and must be deleted manually once unused.
- CloudFormation creates and deletes the version as the stack's CloudFormation execution role, which need `kms:CreateGrant` and `kms:Decrypt` on `kmsKey` to publish it and `kms:RetireGrant` to delete it. A key policy that delegates to IAM needs no change; otherwise it must allow these actions for that role.

## Dependencies

- `@aws-mdaa/l3-construct`
- `@aws-mdaa/cloudwatch-constructs`
- `aws-cdk-lib`
- `constructs`
